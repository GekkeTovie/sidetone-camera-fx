/**
 * SideTone Camera FX: Electron main process.
 *
 * Owns the window and tray, starts the local CameraHost, and exposes a small
 * typed IPC surface to the UI. It never opens the HID deck; SideTone stays the
 * owner of the deck and plays the sound.
 */
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  session,
  shell,
  type NativeImage,
} from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CameraHost } from './host/host.js';
import { DirectVirtualCam } from './vcam/output.js';
import { getVcamStatus, runVcamAction } from './vcam/setup.js';
import {
  clearObsPassword,
  hasObsPassword,
  loadObsPassword,
  obsPasswordStorageMode,
  saveObsPassword,
} from './host/obs-secret.js';
import type {
  ActionId,
  AppInfo,
  CameraFxApi,
  CameraFxConfig,
  HostSnapshot,
  PlayResult,
  VcamState,
  VcamStatus,
} from './contracts.js';

const APP_TITLE = 'SideTone Camera FX';
const CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'none'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

// Original 32x32 icon (dark disc, red ring, warm centre), generated locally.
const ICON_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAjklEQVR4nO3UsQ2AMAxE0cyAKBiDgv3HYAYGoA8DgC627zAiiiW3/q9JShnzp5nmpVr3s7AcwsRphCIeRijjbgQ6cmxrcykEG6cRingLkRIPIdRxhKAB9dxvmwZ4iiPEAAxAf68g9R9I/QnVCHccAbwIdAcCFAgqbkFE1xx/A+GOKxHhuAJBx6MQabjruQDKiDvxgS1RRgAAAABJRU5ErkJggg==';

type InvokableApi = Omit<CameraFxApi, 'onSnapshot' | 'onLog'>;

let mainWindow: BrowserWindow | null = null;
let previewWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let host: CameraHost | null = null;
let hostDataDir = '';
let overlayUrl = '';
let vcam: DirectVirtualCam | null = null;
let vcamStatus: VcamStatus | null = null;
let vcamLastError: string | null = null;
const VCAM_WIDTH = 1280;
const VCAM_HEIGHT = 720;
const VCAM_FPS = 15;
let quitting = false;
let shutdownStarted = false;
let shutdownDone = false;

function resolveSidetoneDataDir(): string {
  const override = (process.env.SIDETONE_USER_DATA ?? process.env.SOUNDBOARD_USER_DATA)?.trim();
  if (override) return path.resolve(override);
  if (process.platform === 'win32') {
    return path.join(
      process.env.APPDATA ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming'),
      'Sidetone',
    );
  }
  return path.join(process.env.HOME ?? '.', '.config', 'Sidetone');
}

function iconImage(): NativeImage {
  try {
    const image = nativeImage.createFromBuffer(Buffer.from(ICON_PNG_BASE64, 'base64'));
    if (!image.isEmpty()) return image;
  } catch {
    /* fall through to empty image */
  }
  return nativeImage.createEmpty();
}

function logLine(message: string): void {
  console.log(message);
  sendToUi('camera-fx:log', message);
}

function sendToUi(channel: string, payload: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  if (contents.isDestroyed() || contents.isLoadingMainFrame()) return;
  try {
    contents.send(channel, payload);
  } catch {
    /* window is closing */
  }
}

function sendSnapshot(): void {
  if (!host) return;
  try {
    sendToUi('camera-fx:snapshot', host.snapshot());
  } catch {
    /* host is stopping */
  }
}

function requireHost(): CameraHost {
  if (!host) throw new Error('The camera host is not running.');
  return host;
}

/**
 * Electron reads app files from app.asar in a packaged build, but a native
 * executable (setup/writer) must run from the unpacked folder next to it.
 */
function vcamRoot(): string {
  const root = app.getAppPath();
  return root.endsWith('.asar') ? `${root}.unpacked` : root;
}

function emptyVcamStatus(): VcamStatus {
  return {
    supported: process.platform === 'win32',
    installed: false,
    complete: false,
    dll64: null,
    dll32: null,
    dll64Exists: false,
    dll32Exists: false,
    directShow64: false,
    directShow32: false,
    target: path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'SideTone Camera FX', 'virtualcam'),
    admin: false,
  };
}

function currentVcamState(): VcamState {
  return {
    status: vcamStatus ?? emptyVcamStatus(),
    active: Boolean(vcam?.isActive),
    frames: vcam?.frameCount ?? 0,
    width: VCAM_WIDTH,
    height: VCAM_HEIGHT,
    fps: VCAM_FPS,
    error: vcamLastError ?? vcam?.lastError ?? null,
  };
}

async function refreshVcamState(): Promise<VcamState> {
  vcamStatus = await getVcamStatus(vcamRoot());
  return currentVcamState();
}

async function stopDirectVirtualCam(): Promise<void> {
  const direct = vcam;
  if (direct?.isActive) {
    try {
      await direct.stop();
    } catch (error) {
      logLine(`[vcam] stop failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try {
    host?.setDirectOutput(false);
  } catch {
    /* host is stopping */
  }
}

function configureSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  // Only the UI (loaded from file://) gets the strict CSP. The local overlay
  // preview is served over http://127.0.0.1 and needs its WebSocket allowed.
  ses.webRequest.onHeadersReceived({ urls: ['file://*/*'] }, (details, callback) => {
    const responseHeaders = { ...(details.responseHeaders ?? {}) };
    responseHeaders['Content-Security-Policy'] = [CSP];
    responseHeaders['X-Content-Type-Options'] = ['nosniff'];
    callback({ responseHeaders });
  });
}

function createWindow(): void {
  const uiFile = path.join(app.getAppPath(), 'src', 'ui', 'index.html');
  const uiFileUrl = pathToFileURL(uiFile).toString();
  const preloadPath = path.join(__dirname, 'preload.js');

  mainWindow = new BrowserWindow({
    width: 1260,
    height: 860,
    minWidth: 1024,
    minHeight: 720,
    show: false,
    title: APP_TITLE,
    backgroundColor: '#0b0d10',
    icon: iconImage(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);

  const win = mainWindow;
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('close', (event) => {
    if (!quitting && tray) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (url !== uiFileUrl) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  contents.on('did-finish-load', () => {
    sendSnapshot();
  });

  void win.loadFile(uiFile).catch((error: unknown) => {
    logLine(`[ui] failed to load ${uiFile}: ${error instanceof Error ? error.message : String(error)}`);
  });
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray(): void {
  try {
    const icon = iconImage().resize({ width: 16, height: 16 });
    tray = new Tray(icon);
    tray.setToolTip(APP_TITLE);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show SideTone Camera FX', click: () => showWindow() },
        {
          label: 'Emergency stop (clear overlay)',
          click: () => {
            void requireHost()
              .panic()
              .catch((error: unknown) => logLine(`[panic] ${error instanceof Error ? error.message : String(error)}`));
          },
        },
        { type: 'separator' },
        {
          label: 'Quit',
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ]),
    );
    tray.on('click', () => showWindow());
    tray.on('double-click', () => showWindow());
  } catch (error) {
    tray = null;
    logLine(`[tray] could not create tray icon: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function startHost(): Promise<void> {
  hostDataDir = resolveSidetoneDataDir();
  fs.mkdirSync(hostDataDir, { recursive: true });

  const savedPassword = loadObsPassword(hostDataDir);
  const cameraHost = new CameraHost({
    homeDir: hostDataDir,
    overlayDir: path.join(app.getAppPath(), 'src', 'overlay'),
    log: (message) => logLine(message),
  });
  if (savedPassword) cameraHost.setObsPassword(savedPassword);
  cameraHost.on('snapshot', (snapshot: HostSnapshot) => {
    sendToUi('camera-fx:snapshot', snapshot);
  });
  host = cameraHost;

  const started = await cameraHost.start();
  overlayUrl = started.overlayUrl;
  logLine(`[host] listening on 127.0.0.1:${started.port}`);
}

async function stopHost(): Promise<void> {
  const cameraHost = host;
  host = null;
  if (cameraHost) {
    try {
      await cameraHost.stop();
    } catch (error) {
      console.error('[host] stop failed:', error);
    }
  }
}

function openOverlayPreview(): void {
  if (previewWindow && !previewWindow.isDestroyed()) {
    previewWindow.close();
    previewWindow = null;
    return;
  }
  if (!overlayUrl) throw new Error('The overlay is not ready yet. Wait for the host to start.');

  const preview = new BrowserWindow({
    width: 640,
    height: 360,
    title: 'SideTone Camera FX overlay preview',
    alwaysOnTop: true,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: true,
    minimizable: false,
    maximizable: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  previewWindow = preview;
  preview.setAlwaysOnTop(true, 'screen-saver');
  preview.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  preview.on('closed', () => {
    if (previewWindow === preview) previewWindow = null;
  });
  void preview.loadURL(overlayUrl).catch((error: unknown) => {
    logLine(`[preview] ${error instanceof Error ? error.message : String(error)}`);
  });
}

function safeExternalUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(String(raw));
  } catch {
    throw new Error('That is not a valid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https links can be opened.');
  }
  return parsed.toString();
}

function buildApi(): InvokableApi {
  return {
    getSnapshot: async (): Promise<HostSnapshot> => requireHost().snapshot(),

    updateConfig: async (patch: Partial<CameraFxConfig>): Promise<HostSnapshot> => {
      if (!patch || typeof patch !== 'object') throw new Error('A config object is required.');
      return requireHost().updateConfig(patch);
    },

    playAction: async (actionId: ActionId, opts?: { withSound?: boolean }): Promise<PlayResult> =>
      requireHost().playAction(actionId, opts ?? {}),

    testSound: async (soundId: string): Promise<void> => {
      if (typeof soundId !== 'string') throw new Error('A sound id is required.');
      await requireHost().testSound(soundId);
    },

    panic: async (): Promise<void> => {
      await requireHost().panic();
    },

    reset: async (): Promise<HostSnapshot> => requireHost().reset(),

    captureCleanPlate: async (): Promise<HostSnapshot> => requireHost().captureCleanPlate(),

    connectObs: async (password?: string): Promise<HostSnapshot> => {
      const cameraHost = requireHost();
      if (typeof password === 'string' && password.length > 0) {
        const storage = saveObsPassword(hostDataDir, password);
        cameraHost.setObsPassword(password);
        logLine(`[obs] password stored (${storage})`);
      }
      return cameraHost.connectObs();
    },

    saveObsPassword: async (password: string): Promise<{ storage: 'safeStorage' | 'session-only' }> => {
      const cameraHost = requireHost();
      if (typeof password !== 'string') throw new Error('The password must be text.');
      if (password.length === 0) {
        clearObsPassword(hostDataDir);
        cameraHost.setObsPassword('');
        return { storage: obsPasswordStorageMode() };
      }
      const storage = saveObsPassword(hostDataDir, password);
      cameraHost.setObsPassword(password);
      logLine(`[obs] password stored (${storage})`);
      return { storage };
    },

    clearObsPassword: async (): Promise<void> => {
      clearObsPassword(hostDataDir);
      requireHost().setObsPassword('');
    },

    hasObsPassword: async (): Promise<boolean> => hasObsPassword(hostDataDir),

    refreshSidetone: async (): Promise<HostSnapshot> => {
      const cameraHost = requireHost();
      await cameraHost.refreshSidetone();
      return cameraHost.snapshot();
    },

    openOverlayPreview: async (): Promise<void> => {
      openOverlayPreview();
    },

    openExternal: async (url: string): Promise<void> => {
      await shell.openExternal(safeExternalUrl(url));
    },

    getAppInfo: async (): Promise<AppInfo> => ({
      version: app.getVersion(),
      homeDir: hostDataDir,
      overlayUrl,
      sidetoneDataDir: hostDataDir,
      obsPasswordStorage: obsPasswordStorageMode(),
      platform: process.platform,
    }),

    getVcamState: async (): Promise<VcamState> => {
      if (!vcamStatus) return refreshVcamState();
      return currentVcamState();
    },

    refreshVcamStatus: async (): Promise<VcamState> => refreshVcamState(),

    installVcam: async (): Promise<VcamState> => {
      vcamLastError = null;
      await runVcamAction(vcamRoot(), 'install');
      logLine('[vcam] virtual camera filter installed and registered.');
      return refreshVcamState();
    },

    uninstallVcam: async (): Promise<VcamState> => {
      await stopDirectVirtualCam();
      vcamLastError = null;
      await runVcamAction(vcamRoot(), 'uninstall');
      logLine('[vcam] virtual camera filter unregistered and removed.');
      return refreshVcamState();
    },

    startVirtualCam: async (): Promise<VcamState> => {
      const cameraHost = requireHost();
      if (!vcamStatus) await refreshVcamState();
      if (!vcamStatus?.installed) {
        throw new Error('Install the bundled virtual camera filter first.');
      }
      vcamLastError = null;
      if (!vcam) {
        vcam = new DirectVirtualCam({
          rootDir: vcamRoot(),
          sourceHtmlPath: path.join(app.getAppPath(), 'src', 'vcam', 'vcam-source.html'),
          preloadPath: path.join(__dirname, 'vcam-preload.js'),
          overlayUrl,
          width: VCAM_WIDTH,
          height: VCAM_HEIGHT,
          fps: VCAM_FPS,
          log: logLine,
          onStopped: (error) => {
            if (error) vcamLastError = error;
            try {
              host?.setDirectOutput(false);
            } catch {
              /* host is stopping */
            }
            sendToUi('camera-fx:vcam', currentVcamState());
          },
        });
      }
      try {
        await vcam.start();
      } catch (error) {
        vcamLastError = error instanceof Error ? error.message : String(error);
        logLine(`[vcam] start failed: ${vcamLastError}`);
        throw error;
      }
      cameraHost.setDirectOutput(true);
      logLine(`[vcam] direct virtual camera started (${VCAM_WIDTH}x${VCAM_HEIGHT} @ ${VCAM_FPS} fps).`);
      return currentVcamState();
    },

    stopVirtualCam: async (): Promise<VcamState> => {
      await stopDirectVirtualCam();
      logLine('[vcam] direct virtual camera stopped.');
      return currentVcamState();
    },
  };
}

function registerIpc(): void {
  const api = buildApi();
  const allowed = new Set(Object.keys(api));
  ipcMain.handle('camera-fx:invoke', async (event, method: unknown, args: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error('This window may not call the camera API.');
    }
    if (typeof method !== 'string' || !allowed.has(method)) {
      throw new Error('Unknown Camera FX method.');
    }
    const fn = (api as unknown as Record<string, (...params: unknown[]) => Promise<unknown>>)[method];
    const list = Array.isArray(args) ? args : [];
    return fn.apply(api, list);
  });
}

async function shutdown(): Promise<void> {
  quitting = true;
  await stopDirectVirtualCam();
  try {
    previewWindow?.close();
  } catch {
    /* already closed */
  }
  previewWindow = null;
  try {
    tray?.destroy();
  } catch {
    /* already destroyed */
  }
  tray = null;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.destroy();
  }
  mainWindow = null;
  await stopHost();
}

function bootstrapApp(): void {
  app.setAppUserModelId('nl.geketovie.sidetone-camera-fx');

  app.on('second-instance', () => {
    showWindow();
  });

  // Let a console or service stop the app cleanly so the local host closes.
  process.on('SIGTERM', () => {
    quitting = true;
    app.quit();
  });
  process.on('SIGINT', () => {
    quitting = true;
    app.quit();
  });

  app.on('before-quit', (event) => {
    quitting = true;
    if (shutdownDone) return;
    event.preventDefault();
    if (shutdownStarted) return;
    shutdownStarted = true;
    void shutdown()
      .catch((error) => console.error('[shutdown] failed:', error))
      .finally(() => {
        shutdownDone = true;
        app.quit();
      });
  });

  app.on('window-all-closed', () => {
    // With a tray icon the app keeps running in the background.
    if (!tray) app.quit();
  });

  app.on('activate', () => {
    if (mainWindow) showWindow();
    else if (host) createWindow();
  });

  void app
    .whenReady()
    .then(async () => {
      configureSession();
      Menu.setApplicationMenu(null);
      registerIpc();
      try {
        await startHost();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('[startup] camera host failed:', error);
        dialog.showErrorBox(APP_TITLE, `The camera host could not start.\n\n${message}`);
        quitting = true;
        shutdownDone = true;
        app.quit();
        return;
      }
      createWindow();
      createTray();
    })
    .catch((error: unknown) => {
      console.error('[startup] failed:', error);
      const message = error instanceof Error ? error.message : String(error);
      dialog.showErrorBox(APP_TITLE, `SideTone Camera FX could not start.\n\n${message}`);
      app.quit();
    });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  bootstrapApp();
}
