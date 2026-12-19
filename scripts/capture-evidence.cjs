/*
 * Renders real overlay screenshots for SideTone Camera FX evidence.
 *
 * Run inside Electron (not plain Node), from the repo root:
 *   node_modules/electron/dist/electron.exe scripts/capture-evidence.cjs
 *
 * It starts the real mock OBS WebSocket 5 server, the real CameraHost and a
 * real overlay Browser Source window, then captures each action via
 * webContents.capturePage(). The dark backdrop is a stand-in for the live
 * camera behind the transparent overlay; no overlay file is modified.
 */
'use strict';

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const EVIDENCE_DIR = path.join(ROOT, 'docs', 'evidence');
const HOME_DIR = path.join(ROOT, '.tmp', 'evidence-home');
const OVERLAY_DIR = path.join(ROOT, 'src', 'overlay');
const BACKDROP = '#101418';
const VIEW = { width: 1280, height: 720 };

app.disableHardwareAcceleration();
app.setPath('userData', path.join(os.tmpdir(), 'sidetone-camera-fx-evidence'));
// Keep the app alive while the mock-camera helper window comes and goes.
app.on('window-all-closed', () => {});
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function log(...parts) {
  console.log('[evidence]', ...parts);
}

/** Draws an original synthetic "empty room" frame for the mock OBS camera. */
async function renderMockCameraFrame() {
  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  try {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><html><body style="margin:0"><canvas id="c" width="1280" height="720"></canvas></body></html>'));
    const dataUrl = await win.webContents.executeJavaScript(`(() => {
      const c = document.getElementById('c');
      const x = c.getContext('2d');
      const w = c.width, h = c.height;
      const wall = x.createLinearGradient(0, 0, 0, h * 0.72);
      wall.addColorStop(0, '#2a3a4c');
      wall.addColorStop(1, '#151c25');
      x.fillStyle = wall;
      x.fillRect(0, 0, w, h);
      // floor
      x.fillStyle = '#1b222b';
      x.beginPath();
      x.moveTo(0, h * 0.68);
      x.lineTo(w, h * 0.68);
      x.lineTo(w, h);
      x.lineTo(0, h);
      x.closePath();
      x.fill();
      x.strokeStyle = 'rgba(255,255,255,0.05)';
      x.lineWidth = 2;
      for (let i = 0; i <= 8; i += 1) {
        x.beginPath();
        x.moveTo((w / 8) * i, h * 0.68);
        x.lineTo(w * 0.5 + (i - 4) * w * 0.16, h);
        x.stroke();
      }
      // warm lamp glow on the right
      const lamp = x.createRadialGradient(w * 0.8, h * 0.3, 10, w * 0.8, h * 0.3, h * 0.55);
      lamp.addColorStop(0, 'rgba(255, 202, 120, 0.35)');
      lamp.addColorStop(1, 'rgba(255, 202, 120, 0)');
      x.fillStyle = lamp;
      x.fillRect(0, 0, w, h);
      // desk
      x.fillStyle = '#3a2a20';
      x.fillRect(w * 0.08, h * 0.58, w * 0.46, h * 0.07);
      x.fillStyle = '#2a1d15';
      x.fillRect(w * 0.1, h * 0.65, w * 0.02, h * 0.16);
      x.fillRect(w * 0.5, h * 0.65, w * 0.02, h * 0.16);
      // monitor
      x.fillStyle = '#0d1116';
      x.fillRect(w * 0.17, h * 0.38, w * 0.24, h * 0.18);
      x.fillStyle = '#1c2b38';
      x.fillRect(w * 0.18, h * 0.395, w * 0.22, h * 0.15);
      x.fillStyle = '#263a4a';
      x.fillRect(w * 0.2, h * 0.42, w * 0.11, h * 0.02);
      x.fillRect(w * 0.2, h * 0.455, w * 0.17, h * 0.014);
      x.fillRect(w * 0.2, h * 0.485, w * 0.14, h * 0.014);
      // chair
      x.fillStyle = '#151a20';
      x.beginPath();
      x.ellipse(w * 0.62, h * 0.82, w * 0.1, h * 0.12, 0, 0, Math.PI * 2);
      x.fill();
      x.fillRect(w * 0.6, h * 0.64, w * 0.04, h * 0.16);
      // plant
      x.fillStyle = '#6b4a32';
      x.fillRect(w * 0.89, h * 0.68, w * 0.05, h * 0.1);
      x.fillStyle = '#3f7a4a';
      for (let i = 0; i < 5; i += 1) {
        x.save();
        x.translate(w * 0.915, h * 0.67);
        x.rotate(-0.75 + i * 0.37);
        x.beginPath();
        x.ellipse(0, -h * 0.08, w * 0.018, h * 0.09, 0, 0, Math.PI * 2);
        x.fill();
        x.restore();
      }
      // poster
      x.fillStyle = '#7a3a2b';
      x.fillRect(w * 0.72, h * 0.18, w * 0.11, h * 0.22);
      x.fillStyle = '#f0c27a';
      x.beginPath();
      x.arc(w * 0.775, h * 0.29, h * 0.055, 0, Math.PI * 2);
      x.fill();
      // subtle camera label
      x.fillStyle = 'rgba(255,255,255,0.32)';
      x.font = '700 20px "Segoe UI", Arial, sans-serif';
      x.fillText('MOCK OBS CAMERA · EMPTY ROOM', w * 0.03, h * 0.955);
      return c.toDataURL('image/jpeg', 0.82);
    })()`);
    return dataUrl;
  } finally {
    win.destroy();
  }
}

async function waitFor(predicate, timeoutMs, label, intervalMs = 50) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await wait(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

async function main() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.rmSync(HOME_DIR, { recursive: true, force: true });
  fs.mkdirSync(HOME_DIR, { recursive: true });

  const { startMockObs } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'mock-obs.mjs')).href);
  const { CameraHost } = require(path.join(ROOT, 'dist', 'host', 'host.js'));

  const mockScreenshot = await renderMockCameraFrame();
  const mock = await startMockObs({ port: 0, screenshotDataUrl: mockScreenshot, virtualCam: false });
  log('mock OBS at', mock.url);

  const host = new CameraHost({
    homeDir: HOME_DIR,
    overlayDir: OVERLAY_DIR,
    log: (line) => log(line),
    autoConnect: false,
  });

  let overlayWin = null;
  const captured = [];
  let exitCode = 0;

  try {
    const started = await host.start();
    log('host at', started.overlayUrl);

    overlayWin = new BrowserWindow({
      width: VIEW.width,
      height: VIEW.height,
      useContentSize: true,
      show: false,
      focusable: false,
      skipTaskbar: true,
      backgroundColor: BACKDROP,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        paintWhenInitiallyHidden: true,
      },
    });
    overlayWin.setMenuBarVisibility(false);
    overlayWin.webContents.on('console-message', (_event, level, message) => {
      log('[overlay console]', level, message);
    });
    overlayWin.webContents.on('render-process-gone', (_event, details) => {
      log('[overlay gone]', JSON.stringify(details));
    });
    overlayWin.webContents.on('did-fail-load', (_event, code, description) => {
      log('[overlay load failed]', code, description);
    });
    log('loading overlay URL', started.overlayUrl);
    await overlayWin.loadURL(started.overlayUrl);
    log('overlay URL loaded');
    // Keep the window invisible to the user but visible to Chromium so rAF runs at 60 fps.
    overlayWin.setBounds({ x: -4000, y: -4000, width: VIEW.width, height: VIEW.height });
    overlayWin.showInactive();
    overlayWin.webContents.setBackgroundThrottling(false);

    log('updating config (enable + mock OBS url)');
    const snapAfterConfig = await host.updateConfig({
      enabled: true,
      obs: { ...host.getConfig().obs, url: mock.url },
      actionSettings: { flashbang: { enabled: true } },
    });
    log('config updated; obs=', JSON.stringify(snapAfterConfig.obs), 'overlay=', JSON.stringify(snapAfterConfig.overlay));
    if (!snapAfterConfig) throw new Error('updateConfig returned no snapshot');

    await waitFor(
      () => {
        const s = host.snapshot();
        return s.obs.status === 'connected' && s.obs.sceneReady && s.overlay.ready && s.overlay.clients > 0;
      },
      20000,
      'OBS + overlay ready',
    );
    log('OBS connected, scene ready, overlay ready');
    await wait(400);

    // Capture an empty-room clean plate from the mock camera screenshot.
    await host.captureCleanPlate();
    await wait(250);
    log('clean plate captured, hasCleanPlate =', host.snapshot().hasCleanPlate);

    async function capture(name, note) {
      const image = await overlayWin.webContents.capturePage();
      const png = image.toPNG();
      const target = path.join(EVIDENCE_DIR, name);
      fs.writeFileSync(target, png);
      const size = image.getSize();
      captured.push({ file: name, bytes: png.length, width: size.width, height: size.height, note });
      log('saved', name, png.length + ' bytes', size.width + 'x' + size.height);
      if (png.length < 5000) log('WARNING small file', name);
    }

    // Each entry: action id, target file, capture delays after playAction resolves.
    const plan = [
      { id: 'flashbang', shots: [{ at: 300, file: '01-flashbang.png', note: 'Explosion burst (first white pulse tail and burst)' }] },
      { id: 'element-of-surprise', shots: [{ at: 650, file: '02-element-of-surprise.png', note: 'Shock burst and text stamp over the live camera' }] },
      { id: 'naruto-disappear', shots: [{ at: 850, file: '03-naruto-disappear.png', note: 'Clean-plate empty room with smoke/leaf mark (disappeared)' }] },
      { id: 'wood-log', shots: [{ at: 1350, file: '04-wood-log.png', note: 'Original wood log on the clean plate with smoke' }] },
      {
        id: 'instant-transmission',
        shots: [
          { at: 520, file: '05-instant-transmission.png', note: 'Gesture and aura over the live camera' },
          { at: 4200, file: '05-instant-transmission-hidden.png', note: 'Hidden phase on the clean plate with countdown' },
        ],
      },
      { id: 'emergency-meeting', shots: [{ at: 1600, file: '06-emergency-meeting.png', note: 'Freeze frame with red emergency banner' }] },
      { id: 'za-warudo', shots: [{ at: 2300, file: '07-za-warudo.png', note: 'Sepia freeze frame with gold clock' }] },
      { id: 'you-died', shots: [{ at: 1500, file: '08-you-died.png', note: 'Desaturated freeze frame with title' }] },
      { id: 'fake-bsod', shots: [{ at: 1500, file: '09-fake-bsod.png', note: 'Fake blue screen overlay' }] },
      { id: 'rage-quit', shots: [{ at: 850, file: '10-rage-quit.png', note: 'Shake, red burst and flying controller' }] },
      { id: 'anime-power-up', shots: [{ at: 1300, file: '11-anime-power-up.png', note: 'Speed lines and aura' }] },
      { id: 'buffering', shots: [{ at: 1300, file: '12-buffering.png', note: 'Pixelated freeze with spinner' }] },
      { id: 'censored', shots: [{ at: 850, file: '13-censored.png', note: 'Mosaic patch and CENSORED stamp' }] },
      { id: 'shock-punch-in', shots: [{ at: 520, file: '14-shock-punch-in.png', note: 'Zoomed punch-in frame with impact stamp' }] },
      { id: 'boss-intro', shots: [{ at: 1500, file: '15-boss-intro.png', note: 'Boss name card and draining health bar' }] },
      {
        id: 'togi-sunflower',
        shots: [
          { at: 600, file: '16-togi-sunflower.png', note: 'Original two-figure placeholder phase' },
          { at: 2450, file: '16-togi-sunflower-flower.png', note: 'Original sunflower phase after the fade' },
        ],
      },
    ];

    for (const item of plan) {
      const actionId = item.id;
      const result = await host.playAction(actionId, { withSound: false });
      if (!result.accepted) throw new Error(`playAction ${actionId} rejected: ${result.message}`);
      let elapsed = 0;
      for (const shot of item.shots) {
        const remaining = shot.at - elapsed;
        if (remaining > 0) await wait(remaining);
        elapsed = shot.at;
        await capture(shot.file, shot.note);
      }
      await host.panic();
      await wait(260);
    }

    // Naruto fallback: remove the clean plate and verify the limited smoke overlay.
    fs.rmSync(path.join(HOME_DIR, 'assets', 'clean-plate.jpg'), { force: true });
    await host.updateConfig({ cleanPlateFile: '' });
    const fallbackSnap = host.snapshot();
    if (fallbackSnap.hasCleanPlate) throw new Error('clean plate still present for fallback capture');
    const fallbackResult = await host.playAction('naruto-disappear', { withSound: false });
    if (!fallbackResult.accepted) throw new Error(`fallback playAction rejected: ${fallbackResult.message}`);
    if (!fallbackResult.fallback) log('WARNING fallback flag not set on result');
    await wait(700);
    await capture('03-naruto-disappear-fallback.png', 'No clean plate: limited smoke-only fallback; camera stays visible');
    await host.panic();
    await wait(250);

    log('overlay captures done:', captured.length);
    fs.writeFileSync(path.join(EVIDENCE_DIR, '_capture.json'), JSON.stringify({ view: VIEW, backdrop: BACKDROP, captured }, null, 2));
  } catch (error) {
    console.error('[evidence] FAILED:', error && error.stack ? error.stack : error);
    exitCode = 1;
  } finally {
    try {
      if (overlayWin && !overlayWin.isDestroyed()) overlayWin.destroy();
    } catch (_err) {}
    try {
      await host.stop();
    } catch (_err) {}
    try {
      await mock.close();
    } catch (_err) {}
    fs.rmSync(HOME_DIR, { recursive: true, force: true });
  }
  app.exit(exitCode);
}

app.whenReady().then(main).catch((error) => {
  console.error('[evidence] startup failed:', error && error.stack ? error.stack : error);
  app.exit(1);
});
