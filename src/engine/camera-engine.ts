/**
 * CameraEngine: the shared overlay + OBS engine of SideTone Camera FX.
 *
 * It serves the overlay page on 127.0.0.1, keeps a token-protected WebSocket
 * for the OBS Browser Source, connects to OBS WebSocket 5.x, and turns cues
 * (deck cues from the standalone bridge or sound.play events from the SideTone
 * extension runtime) into camera effects. The camera layer is never hidden and
 * the OBS Program scene is never changed: everything is an overlay on top.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { ACTIONS, actionById, actionEnabled, bindingForSound, isActionId } from '../core/actions.js';
import { resolveCustomPreset } from '../core/presets.js';
import { loadConfig, normalizeConfig, saveConfig } from '../core/config.js';
import { CueGate } from '../core/state.js';
import type {
  ActionId,
  ActionSpec,
  BridgeDeckCancel,
  BridgeDeckCue,
  BridgeDeckGo,
  CameraEngineOptions,
  CameraFxConfig,
  CueBlockReason,
  CueDecision,
  EngineVisibleEvent,
  HostSnapshot,
  ObsClientLike,
  ObsSetupOptions,
  ObsSetupResult,
  ObsStatus,
  OverlayCueMessage,
  OverlayHostMessage,
  PlayResult,
  RunningAction,
  TriggerSoundOptions,
} from '../contracts.js';

const SCREENSHOT_TIMEOUT_MS = 400;
const PREPARED_TIMEOUT_MS = 150;
const DECK_GO_TIMEOUT_MS = 750;
const WATCHDOG_MS = 1000;

type ObsManagerLike = {
  connect(url: string, password?: string): Promise<ObsStatus>;
  status(): ObsStatus;
  ensureSetup(options: ObsSetupOptions): Promise<ObsSetupResult>;
  getVirtualCamStatus(): Promise<boolean>;
  startVirtualCam(): Promise<void>;
  stopVirtualCam?(): Promise<void>;
  captureSourceScreenshot(sourceName: string, width?: number): Promise<string>;
  refreshBrowserSource(inputName: string): Promise<void>;
  disconnect(): void;
  findCameraCandidates?(): Promise<{ name: string; kind: string }[]>;
};

type PreparedCue = {
  cueId: string;
  action: ActionSpec;
  fallback: boolean;
  durationMs: number;
  params: Record<string, unknown>;
  freezeDataUrl?: string;
  hasCleanPlate: boolean;
  cleanPlateUrl: string;
  bossName?: string;
  /** Epoch ms when the trigger arrived; used for the visible latency. */
  receivedAt: number;
};

type PendingPrepared = {
  resolve: (ok: boolean) => void;
  timer: NodeJS.Timeout;
};

type PendingDeck = {
  prepared: PreparedCue;
  timer: NodeJS.Timeout;
};

type PrepareResult =
  | { ok: true; prepared: PreparedCue }
  | { ok: false; reason: CueBlockReason; message: string };

type PrepareOptions = {
  /** When true a missing screenshot is tolerated: the overlay draws without freeze. */
  allowMissingFreeze?: boolean;
  /** Per-sound overrides from extensions.json. */
  extraParams?: Record<string, unknown>;
  /** Epoch ms when the trigger arrived; used for the visible latency. */
  receivedAt?: number;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withTimeout<T>(task: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`${label} timed out after ${ms} ms`));
    }, ms);
    timer.unref?.();
    task.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function isObsManager(value: unknown): value is ObsManagerLike {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ObsManagerLike>;
  return (
    typeof candidate.ensureSetup === 'function' &&
    typeof candidate.captureSourceScreenshot === 'function'
  );
}

function cleanPlateUrlFor(port: number, token: string, version: number): string {
  return `http://127.0.0.1:${port}/asset/clean-plate?token=${encodeURIComponent(token)}&v=${version}`;
}

export class CameraEngine extends EventEmitter {
  private readonly options: CameraEngineOptions;
  private readonly homeDir: string;
  private readonly overlayDir: string;
  private readonly configSource: 'file' | 'memory';
  protected readonly log: (message: string) => void;

  private config: CameraFxConfig;
  private gate: CueGate;
  private token = '';
  private port = 0;
  private obsPassword = '';

  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private overlayClients = new Set<WebSocket>();
  private uiClients = new Set<WebSocket>();

  private obsClient: ObsClientLike;
  private manager: ObsManagerLike;
  private usingInjectedManager = false;

  private obsStatus: ObsStatus = { status: 'disconnected', message: 'OBS is not connected.' };
  private sceneReady = false;
  private setupBusy = false;
  private cleanPlateVersion = 0;

  private pendingPrepared = new Map<string, PendingPrepared>();
  private pendingDeck = new Map<string, PendingDeck>();
  private cancelledCues = new Set<string>();
  private deckPreparing = false;
  private activeOverlayId: string | null = null;
  private activeTimer: NodeJS.Timeout | null = null;
  private activeReceivedAt = 0;
  private activeVisibleSent = false;
  private visibleTimer: NodeJS.Timeout | null = null;

  private lastResult: (PlayResult & { at: number }) | null = null;

  private watchdog: NodeJS.Timeout | null = null;
  protected started = false;
  private wroteHostFile = false;
  private directOutput = false;

  constructor(options: CameraEngineOptions) {
    super();
    this.options = options;
    this.homeDir = path.resolve(options.homeDir);
    this.overlayDir = path.resolve(options.overlayDir);
    this.configSource = options.configSource ?? 'file';
    this.log = options.log ?? (() => {});
    this.config =
      this.configSource === 'memory'
        ? normalizeConfig(options.initialConfig ?? {})
        : loadConfig(this.homeDir);
    this.gate = new CueGate(this.config);

    if (options.obs && isObsManager(options.obs)) {
      this.manager = options.obs;
      this.obsClient = options.obs;
      this.usingInjectedManager = true;
    } else {
      // Lazy require keeps the host testable while the OBS slice is injected.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { ObsManager } = require('../host/obs-manager.js') as {
        ObsManager: new (client: ObsClientLike, opts?: { log?: (m: string) => void }) => ObsManagerLike;
      };
      let client = options.obs;
      if (!client) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { ObsClient } = require('../host/obs-client.js') as { ObsClient: new () => ObsClientLike };
        client = new ObsClient();
      }
      this.obsClient = client;
      this.manager = new ObsManager(client, { log: this.log });
    }

    if (this.cleanPlateExists()) this.cleanPlateVersion = 1;
  }

  /**
   * Direct virtual camera mode: the companion writes camera + overlay frames
   * itself (no OBS Studio). Overlay actions then count as available even
   * though OBS is not connected; freeze actions continue on the live camera.
   */
  setDirectOutput(active: boolean): void {
    this.directOutput = Boolean(active);
    this.emitSnapshot();
  }

  private actionsAvailable(): boolean {
    return (this.obsConnected() && this.sceneReady) || this.directOutput;
  }

  // ------------------------------------------------------------------ lifecycle

  async start(): Promise<{ port: number; token: string; overlayUrl: string }> {
    if (this.started) {
      return { port: this.port, token: this.token, overlayUrl: this.overlayUrl() };
    }
    this.started = true;
    await fsp.mkdir(path.join(this.homeDir, 'assets'), { recursive: true });
    if (this.configSource === 'file') this.config = loadConfig(this.homeDir);
    this.gate.configure(this.config);
    if (this.cleanPlateExists()) this.cleanPlateVersion = Math.max(1, this.cleanPlateVersion);

    this.token = randomBytes(24).toString('hex');
    await this.listen(this.options.port ?? 0);

    if (this.options.writeHostFile !== false) await this.writeHostFile();
    this.attachObsEvents();

    if (this.options.autoConnect !== false && this.config.enabled) {
      await this.connectObs().catch(() => undefined);
    }

    this.watchdog = setInterval(() => {
      void this.watchdogTick();
    }, WATCHDOG_MS);
    this.watchdog.unref?.();

    return { port: this.port, token: this.token, overlayUrl: this.overlayUrl() };
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    this.clearActiveTimer();
    for (const pending of this.pendingPrepared.values()) {
      clearTimeout(pending.timer);
      pending.resolve(false);
    }
    this.pendingPrepared.clear();
    for (const pending of this.pendingDeck.values()) clearTimeout(pending.timer);
    this.pendingDeck.clear();
    this.cancelledCues.clear();
    this.gate.panic();

    for (const socket of [...this.overlayClients, ...this.uiClients]) {
      try {
        socket.close();
      } catch {
        /* already closed */
      }
    }
    this.overlayClients.clear();
    this.uiClients.clear();

    if (this.manager) {
      try {
        this.manager.disconnect();
      } catch {
        /* ignore */
      }
    }

    if (this.wss) {
      await new Promise<void>((resolve) => this.wss?.close(() => resolve()));
      this.wss = null;
    }
    if (this.server) {
      const server = this.server;
      this.server = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (this.wroteHostFile) {
      this.wroteHostFile = false;
      await fsp.rm(this.hostFilePath(), { force: true }).catch(() => undefined);
    }
  }

  // -------------------------------------------------------------------- config

  getConfig(): CameraFxConfig {
    return structuredClone(this.config);
  }

  private persistConfig(): void {
    const clean = normalizeConfig(this.config);
    this.config = clean;
    if (this.configSource === 'file') saveConfig(this.homeDir, clean);
    this.options.onConfigPersist?.(structuredClone(clean));
  }

  /** Replaces the in-memory config (extension mode) without connecting or panicking. */
  applyConfig(config: CameraFxConfig): void {
    this.config = normalizeConfig(config);
    this.gate.configure(this.config);
    this.persistConfig();
    this.emitSnapshot();
  }

  setObsPassword(password: string): void {
    this.obsPassword = password ?? '';
  }

  async updateConfig(patch: Partial<CameraFxConfig>): Promise<HostSnapshot> {
    const before = this.config;
    const incoming = (patch ?? {}) as Partial<CameraFxConfig>;
    const merged = {
      ...this.config,
      ...incoming,
      obs: { ...this.config.obs, ...(incoming.obs ?? {}) },
      flash: { ...this.config.flash, ...(incoming.flash ?? {}) },
      actionSettings: { ...this.config.actionSettings, ...(incoming.actionSettings ?? {}) },
      bindings: Array.isArray(incoming.bindings) ? incoming.bindings : this.config.bindings,
    };
    this.config = normalizeConfig(merged);
    this.persistConfig();
    this.gate.configure(this.config);

    if (!this.config.enabled && before.enabled) {
      await this.panic();
      this.setLastResult({ accepted: false, reason: 'disabled', message: 'Camera FX is off.' });
    } else if (this.config.enabled && !before.enabled) {
      if (!this.obsConnected()) {
        await this.connectObs();
      } else if (!this.sceneReady) {
        await this.ensureSetup();
      }
    } else if (this.config.enabled && this.obsConnected()) {
      const setupChanged =
        before.obs.scene !== this.config.obs.scene ||
        before.obs.cameraSource !== this.config.obs.cameraSource ||
        before.obs.overlayInputName !== this.config.obs.overlayInputName ||
        before.obs.overlayWidth !== this.config.obs.overlayWidth ||
        before.obs.overlayHeight !== this.config.obs.overlayHeight ||
        before.obs.url !== this.config.obs.url;
      if (setupChanged) {
        if (before.obs.url !== this.config.obs.url) {
          await this.connectObs();
        } else {
          await this.ensureSetup();
        }
      }
    }

    if (before.obs.url !== this.config.obs.url && this.config.enabled && !this.obsConnected()) {
      await this.connectObs();
    }
    this.emitSnapshot();
    return this.snapshot();
  }

  // ------------------------------------------------------------------ snapshot

  snapshot(): HostSnapshot {
    const obs = this.manager ? this.safeObsStatus() : this.obsStatus;
    const active = this.gate.active();
    return {
      enabled: this.config.enabled,
      obs: {
        ...obs,
        sceneReady: this.sceneReady,
        overlayInputName: this.config.obs.overlayInputName,
      },
      bridge: {
        status: 'disconnected',
        message: 'Standalone deck bridge is not attached.',
      },
      overlay: {
        ready: this.overlayClients.size > 0,
        clients: this.overlayClients.size,
      },
      active,
      lastResult: this.lastResult ? { ...this.lastResult } : null,
      config: structuredClone(this.config),
      hasCleanPlate: this.cleanPlateExists(),
      actions: ACTIONS.map((action) => ({ ...action, enabled: actionEnabled(this.config, action) })),
      sounds: [],
      deck: null,
      libraryLoaded: false,
    };
  }

  private safeObsStatus(): ObsStatus {
    try {
      return { ...this.manager.status() };
    } catch {
      return { ...this.obsStatus };
    }
  }

  private obsConnected(): boolean {
    if (this.usingInjectedManager) return this.obsStatus.status === 'connected';
    return this.obsStatus.status === 'connected' || this.obsClient?.connected === true;
  }

  protected emitSnapshot(): void {
    const snap = this.snapshot();
    for (const socket of this.uiClients) {
      if (socket.readyState === 1) {
        try {
          socket.send(JSON.stringify({ type: 'snapshot', snapshot: snap }));
        } catch {
          /* drop a broken UI socket */
        }
      }
    }
    this.emit('snapshot', snap);
  }

  private setLastResult(result: PlayResult): void {
    this.lastResult = { ...result, at: Date.now() };
  }

  // ---------------------------------------------------------------------- OBS

  private attachObsEvents(): void {
    if (!this.obsClient || typeof this.obsClient.on !== 'function') return;
    this.obsClient.on('disconnected', () => {
      if (!this.started) return;
      this.obsStatus = { ...this.obsStatus, status: 'disconnected', message: 'OBS disconnected.' };
      this.sceneReady = false;
      if (this.gate.active() || this.pendingDeck.size) this.stopActive('obs-disconnected', false);
      this.emitSnapshot();
    });
    this.obsClient.on('error', (error: unknown) => {
      this.log(`[obs] ${errorText(error)}`);
    });
  }

  async connectObs(): Promise<HostSnapshot> {
    if (!this.manager) return this.snapshot();
    this.obsStatus = { status: 'connecting', message: 'Connecting to OBS…' };
    this.emitSnapshot();
    try {
      const connected = await withTimeout(
        this.manager.connect(this.config.obs.url, this.obsPassword || undefined),
        5000,
        'OBS connect',
      );
      const fromManager = connected && typeof connected === 'object' ? connected : this.manager.status();
      if (fromManager?.status !== 'connected') {
        this.obsStatus = {
          ...this.obsStatus,
          ...fromManager,
          status: fromManager?.status === 'error' ? 'error' : 'disconnected',
          message: fromManager?.message || 'OBS is not connected.',
          virtualCam: false,
        };
        this.sceneReady = false;
        this.log(`[obs] connect failed: ${this.obsStatus.message}`);
        this.emitSnapshot();
        return this.snapshot();
      }
      this.obsStatus = {
        ...this.obsStatus,
        ...fromManager,
        status: 'connected',
        message: fromManager.message || 'Connected to OBS.',
      };
      this.sceneReady = false;
      if (this.config.enabled) await this.ensureSetup();
      try {
        const running = await withTimeout(this.manager.getVirtualCamStatus(), 1500, 'Virtual camera status');
        this.obsStatus.virtualCam = running;
        if (this.config.autoStartVirtualCam && !running) {
          await withTimeout(this.manager.startVirtualCam(), 2000, 'Start virtual camera');
          this.obsStatus.virtualCam = true;
        }
      } catch (error) {
        this.log(`[obs] virtual camera status: ${errorText(error)}`);
      }
    } catch (error) {
      this.obsStatus = {
        status: 'error',
        message: `OBS not reachable: ${errorText(error)}`,
        virtualCam: false,
      };
      this.sceneReady = false;
      this.log(`[obs] connect failed: ${errorText(error)}`);
    }
    this.emitSnapshot();
    return this.snapshot();
  }

  private async ensureSetup(): Promise<boolean> {
    if (!this.manager || this.setupBusy) return this.sceneReady;
    if (this.obsStatus.status !== 'connected' && !this.obsClient?.connected) return false;
    this.setupBusy = true;
    try {
      const options: ObsSetupOptions = {
        scene: this.config.obs.scene,
        cameraSource: this.config.obs.cameraSource,
        overlayInputName: this.config.obs.overlayInputName,
        overlayUrl: this.overlayUrl(),
        width: this.config.obs.overlayWidth,
        height: this.config.obs.overlayHeight,
      };
      const result = await withTimeout(this.manager.ensureSetup(options), 5000, 'OBS scene setup');
      this.sceneReady = true;
      if (result.cameraSource && result.cameraSource !== this.config.obs.cameraSource) {
        this.config = normalizeConfig({
          ...this.config,
          obs: { ...this.config.obs, cameraSource: result.cameraSource },
        });
        this.persistConfig();
        this.gate.configure(this.config);
      }
      this.log(
        `[obs] scene ready: ${result.sceneName}; camera ${result.cameraSource}; overlay ${result.overlayInputName}`,
      );
      return true;
    } catch (error) {
      this.sceneReady = false;
      this.log(`[obs] scene setup failed: ${errorText(error)}`);
      return false;
    } finally {
      this.setupBusy = false;
      this.emitSnapshot();
    }
  }

  private async watchdogTick(): Promise<void> {
    if (!this.started) return;
    if (this.config.enabled && this.obsStatus.status === 'connected' && !this.sceneReady && !this.setupBusy) {
      await this.ensureSetup();
    }
  }

  // -------------------------------------------------------------------- server

  private overlayUrl(): string {
    return `http://127.0.0.1:${this.port}/overlay.html?token=${encodeURIComponent(this.token)}`;
  }

  private hostFilePath(): string {
    return path.join(this.homeDir, 'host.json');
  }

  private async writeHostFile(): Promise<void> {
    const file = this.hostFilePath();
    const temp = `${file}.tmp`;
    await fsp.writeFile(temp, JSON.stringify({ port: this.port, token: this.token, pid: process.pid }, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fsp.rename(temp, file);
    this.wroteHostFile = true;
  }

  private async listen(port: number): Promise<void> {
    const server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.server = server;
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname !== '/ws' || url.searchParams.get('token') !== this.token) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const role = url.searchParams.get('role');
        if (role !== 'overlay' && role !== 'ui') {
          socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        this.wss?.handleUpgrade(req, socket, head, (ws) => {
          this.wss?.emit('connection', ws, req);
        });
      } catch {
        socket.destroy();
      }
    });

    this.wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const role = url.searchParams.get('role');
      if (role === 'overlay') this.attachOverlaySocket(ws);
      else this.attachUiSocket(ws);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        const address = server.address();
        if (!address || typeof address === 'string') {
          reject(new Error('The local camera host did not get a port.'));
          return;
        }
        this.port = address.port;
        resolve();
      });
    });
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        this.sendText(res, 405, 'Method not allowed');
        return;
      }
      if (url.pathname === '/asset/clean-plate') {
        if (url.searchParams.get('token') !== this.token) {
          this.sendText(res, 403, 'Forbidden');
          return;
        }
        if (!this.cleanPlateExists()) {
          this.sendText(res, 404, 'No clean plate yet');
          return;
        }
        const file = path.join(this.homeDir, 'assets', path.basename(this.config.cleanPlateFile));
        const body = await fsp.readFile(file);
        res.writeHead(200, {
          'content-type': 'image/jpeg',
          'cache-control': 'no-store',
          'content-length': body.length,
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }

      // The page itself needs the token; its script/style tags are plain files
      // loaded from the same local host and carry no secret.
      if (url.pathname === '/overlay.html' || url.pathname === '/') {
        if (url.searchParams.get('token') !== this.token) {
          this.sendText(res, 403, 'Forbidden');
          return;
        }
        await this.serveOverlayFile('overlay.html', res, req);
        return;
      }
      if (url.pathname === '/overlay.js' || url.pathname === '/overlay.css' || url.pathname === '/engine.js') {
        await this.serveOverlayFile(url.pathname.slice(1), res, req);
        return;
      }
      this.sendText(res, 404, 'Not found');
    } catch (error) {
      this.sendText(res, 500, `Camera host error: ${errorText(error)}`);
    }
  }

  private async serveOverlayFile(
    name: string,
    res: http.ServerResponse,
    req: http.IncomingMessage,
  ): Promise<void> {
    const root = path.resolve(this.overlayDir);
    const target = path.resolve(root, name);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      this.sendText(res, 404, 'Not found');
      return;
    }
    try {
      const body = await fsp.readFile(target);
      const mime: Record<string, string> = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
      };
      res.writeHead(200, {
        'content-type': mime[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': 'no-store',
        'content-length': body.length,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      this.sendText(res, 404, 'Not found');
    }
  }

  private sendText(res: http.ServerResponse, status: number, text: string): void {
    const body = Buffer.from(text, 'utf8');
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'content-length': body.length });
    res.end(body);
  }

  private attachOverlaySocket(ws: WebSocket): void {
    this.overlayClients.add(ws);
    ws.on('message', (data) => this.onOverlayMessage(data.toString()));
    ws.on('close', () => {
      this.overlayClients.delete(ws);
      this.failPendingPrepared();
      const active = this.gate.active();
      if (active) {
        // The page clears itself when the socket closes; the camera underneath
        // is live again. Clear our state so a new cue can start.
        this.stopActive('overlay-disconnected', false);
      } else {
        this.emitSnapshot();
      }
    });
    ws.on('error', (error) => {
      this.log(`[overlay] socket error: ${errorText(error)}`);
    });
  }

  private attachUiSocket(ws: WebSocket): void {
    this.uiClients.add(ws);
    try {
      ws.send(JSON.stringify({ type: 'snapshot', snapshot: this.snapshot() }));
    } catch {
      /* ignore */
    }
    ws.on('message', (data) => {
      try {
        const message = JSON.parse(data.toString()) as { type?: string };
        if (message.type === 'panic') void this.panic();
        if (message.type === 'refresh') this.emitSnapshot();
      } catch {
        /* ignore malformed UI input */
      }
    });
    ws.on('close', () => {
      this.uiClients.delete(ws);
    });
    ws.on('error', () => {
      this.uiClients.delete(ws);
    });
  }

  private onOverlayMessage(raw: string): void {
    let message: { type?: string; id?: string; role?: string; message?: string };
    try {
      message = JSON.parse(raw) as { type?: string; id?: string; role?: string; message?: string };
    } catch {
      return;
    }
    if (message.type === 'hello' || message.type === 'ready') {
      this.sendOverlay({
        type: 'assets',
        hasCleanPlate: this.cleanPlateExists(),
        cleanPlateVersion: this.cleanPlateVersion,
      });
      this.emitSnapshot();
      return;
    }
    if (message.type === 'prepared' && typeof message.id === 'string') {
      const pending = this.pendingPrepared.get(message.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingPrepared.delete(message.id);
        pending.resolve(true);
      }
      return;
    }
    if (message.type === 'started' && typeof message.id === 'string') {
      if (message.id === this.activeOverlayId) this.emitVisible();
      return;
    }
    if (message.type === 'done' && typeof message.id === 'string') {
      if (message.id === this.activeOverlayId) this.stopActive('done', false);
      return;
    }
    if (message.type === 'error') {
      this.log(`[overlay] error${message.id ? ` (${message.id})` : ''}: ${message.message ?? 'unknown'}`);
      if (typeof message.id === 'string') {
        const pending = this.pendingPrepared.get(message.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingPrepared.delete(message.id);
          pending.resolve(false);
        }
      }
    }
  }

  private failPendingPrepared(): void {
    for (const [id, pending] of [...this.pendingPrepared]) {
      clearTimeout(pending.timer);
      this.pendingPrepared.delete(id);
      pending.resolve(false);
    }
  }

  private sendOverlay(message: OverlayHostMessage): boolean {
    let sent = false;
    const data = JSON.stringify(message);
    for (const socket of this.overlayClients) {
      if (socket.readyState !== 1) continue;
      try {
        socket.send(data);
        sent = true;
      } catch {
        /* closed between the check and the send */
      }
    }
    return sent;
  }

  // ------------------------------------------------------------------- bridge

  private sendCueResult(id: string, accepted: boolean, reason?: 'unbound' | 'blocked' | 'unavailable'): void {
    this.options.bridgeSend?.({ type: 'cue-result', id, accepted, ...(reason ? { reason } : {}) });
  }

  private onUnbound(
    cue: BridgeDeckCue,
    result: { accepted: false; reason: 'unbound' | 'blocked' | 'unavailable'; message: string; actionId?: ActionId },
  ): void {
    this.sendCueResult(cue.id, false, result.reason);
    this.setLastResult(result);
    this.emitSnapshot();
  }

  async handleBridgeCue(cue: BridgeDeckCue): Promise<void> {
    if (!cue || typeof cue.id !== 'string' || typeof cue.soundId !== 'string') return;
    const binding = bindingForSound(this.config, cue.soundId);
    if (!binding) {
      this.onUnbound(cue, {
        accepted: false,
        reason: 'unbound',
        message: 'This sound has no camera effect. SideTone plays it normally.',
      });
      return;
    }
    const action = actionById(binding.actionId);
    if (!action) {
      this.onUnbound(cue, {
        accepted: false,
        reason: 'unbound',
        message: 'The bound camera effect no longer exists. SideTone plays the sound normally.',
      });
      return;
    }
    if (!this.config.enabled) {
      this.onUnbound(cue, {
        accepted: false,
        reason: 'unavailable',
        actionId: action.id,
        message: 'Camera FX is off. SideTone plays the sound normally.',
      });
      return;
    }

    const bindingExtra: Record<string, unknown> = binding.preset ? { preset: binding.preset } : {};
    const gateExtra: { durationMs?: number } = {};
    if (action.id === 'custom') {
      const resolved = resolveCustomPreset(bindingExtra, this.config.presets ?? []);
      if (resolved.preset) gateExtra.durationMs = resolved.preset.durationMs;
    }
    const active = this.gate.active();
    const decision = this.gate.canPlay(action.id, {
      hasCleanPlate: this.cleanPlateExists(),
      hasObs: this.actionsAvailable(),
      hasOverlay: this.overlayClients.size > 0,
      ...gateExtra,
    });
    if (!decision.allowed) {
      const reason: 'blocked' | 'unavailable' =
        decision.reason === 'unavailable' ? 'unavailable' : 'blocked';
      this.onUnbound(cue, {
        accepted: false,
        reason,
        actionId: action.id,
        message: decision.message,
      });
      return;
    }

    // A second deck cue while one is still being prepared: short overlays may
    // replace a pending short one, long actions and busy states are rejected.
    if (this.deckPreparing || this.pendingDeck.size > 0) {
      const canReplace =
        action.busyPolicy === 'restart' &&
        [...this.pendingDeck.values()].every((entry) => entry.prepared.action.busyPolicy === 'restart') &&
        !this.deckPreparing;
      if (!canReplace) {
        this.onUnbound(cue, {
          accepted: false,
          reason: 'blocked',
          actionId: action.id,
          message: 'Another camera action is being prepared. Try again in a moment.',
        });
        return;
      }
      this.cancelAllPendingDeck();
    }

    if (active && decision.allowed) {
      // Only short overlays get here while something runs; stop the old visual
      // first. The old action's sound stays governed by SideTone's own playback
      // rules, as the plan describes.
      this.stopActive('restart', true);
    }

    this.deckPreparing = true;
    let preparedResult: PrepareResult;
    try {
      preparedResult = await this.prepareAction(action, decision, `deck-${cue.id}-${randomUUID()}`, {
        extraParams: bindingExtra,
      });
    } catch (error) {
      preparedResult = { ok: false, reason: 'unavailable', message: errorText(error) };
    } finally {
      this.deckPreparing = false;
    }

    if (this.cancelledCues.has(cue.id)) {
      this.cancelledCues.delete(cue.id);
      if (preparedResult.ok) this.sendOverlay({ type: 'stop', id: preparedResult.prepared.cueId, reason: 'cancelled' });
      return;
    }
    if (!preparedResult.ok) {
      const reason = preparedResult.reason === 'unavailable' ? 'unavailable' : 'blocked';
      this.onUnbound(cue, {
        accepted: false,
        reason,
        actionId: action.id,
        message: preparedResult.message,
      });
      return;
    }

    const prepared = preparedResult.prepared;
    const timer = setTimeout(() => {
      const pending = this.pendingDeck.get(cue.id);
      if (!pending) return;
      this.pendingDeck.delete(cue.id);
      this.sendOverlay({ type: 'stop', id: pending.prepared.cueId, reason: 'no-go' });
      this.log(`[deck] no go for ${action.id}; cancelled prepared cue`);
    }, DECK_GO_TIMEOUT_MS);
    timer.unref?.();
    this.pendingDeck.set(cue.id, { prepared, timer });
    this.sendCueResult(cue.id, true);
    this.log(`[deck] accepted ${action.id} for sound ${cue.soundId}; waiting for go`);
  }

  protected handleBridgeGo(go: BridgeDeckGo): void {
    if (!go || typeof go.id !== 'string') return;
    const pending = this.pendingDeck.get(go.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingDeck.delete(go.id);
    const result = this.startPrepared(pending.prepared);
    if (result.accepted) {
      this.setLastResult({ ...result, actionId: pending.prepared.action.id });
    } else {
      this.setLastResult(result);
    }
    this.emitSnapshot();
  }

  protected handleBridgeCancel(cancel: BridgeDeckCancel): void {
    if (!cancel || typeof cancel.id !== 'string') return;
    this.cancelledCues.add(cancel.id);
    setTimeout(() => this.cancelledCues.delete(cancel.id), 5000).unref?.();
    const pending = this.pendingDeck.get(cancel.id);
    if (pending) {
      clearTimeout(pending.timer);
      this.pendingDeck.delete(cancel.id);
      this.sendOverlay({ type: 'stop', id: pending.prepared.cueId, reason: 'cancelled' });
    }
  }

  private cancelAllPendingDeck(): void {
    for (const [id, pending] of [...this.pendingDeck]) {
      clearTimeout(pending.timer);
      this.pendingDeck.delete(id);
      this.sendOverlay({ type: 'stop', id: pending.prepared.cueId, reason: 'replaced' });
    }
  }

  // ------------------------------------------------------------------ actions

  private cleanPlateExists(): boolean {
    if (!this.config.cleanPlateFile) return false;
    try {
      return fs.statSync(path.join(this.homeDir, 'assets', path.basename(this.config.cleanPlateFile))).size > 0;
    } catch {
      return false;
    }
  }

  private paramsFor(
    action: ActionSpec,
    decision: CueDecision & { allowed: true },
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const override: Record<string, unknown> = { ...(this.config.actionSettings[action.id] ?? {}), ...extra };
    const clampNum = (value: unknown, fallback: number, min: number, max: number): number => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    };
    const flashOpacity = clampNum(override.flashOpacity, this.config.flash.maxOpacity, 0, 0.65);
    const flashPulses = Math.round(clampNum(override.flashPulses, this.config.flash.pulses, 1, 2));
    const params: Record<string, unknown> = {
      ...override,
      fallback: decision.fallback,
      maxDurationMs: this.config.maxDurationMs,
      overlayOffsetMs: this.config.overlayOffsetMs,
      flashMaxOpacity: flashOpacity,
      flashPulses,
      flash: { maxOpacity: flashOpacity, pulses: flashPulses },
      cleanPlateVersion: this.cleanPlateVersion,
    };
    delete params.customPreset;
    let visualOffset = clampNum(override.overlayOffsetMs, this.config.overlayOffsetMs, -500, 500);
    if (action.id === 'instant-transmission') {
      const raw = Number(override.hideSeconds ?? 8);
      params.hideSeconds = Math.min(8, Math.max(2, Number.isFinite(raw) ? Math.round(raw) : 8));
    }
    if (action.id === 'boss-intro') params.bossName = String(override.bossName || this.config.bossName);
    if (override.censoredBox && typeof override.censoredBox === 'object') params.censoredBox = override.censoredBox;
    if (action.id === 'custom') {
      const resolved = resolveCustomPreset(override, this.config.presets ?? []);
      params.custom = resolved.params;
      params.presetFound = resolved.preset !== null;
      if (override.overlayOffsetMs === undefined && resolved.preset) {
        visualOffset = clampNum(resolved.preset.offsetMs, 0, -500, 500);
      }
    }
    params.overlayOffsetMs = Math.round(visualOffset);
    return params;
  }

  private async prepareAction(
    action: ActionSpec,
    decision: CueDecision & { allowed: true },
    cueId: string,
    options: PrepareOptions = {},
  ): Promise<PrepareResult> {
    if (this.overlayClients.size === 0) {
      return {
        ok: false,
        reason: 'unavailable',
        message: 'The overlay page is not connected. Open the SideTone Camera FX scene in OBS or press Reset camera view.',
      };
    }

    let freezeDataUrl: string | undefined;
    let screenshotFailed = false;
    const needsFreeze = action.needsScreenshot && !decision.fallback;
    if (needsFreeze) {
      const source = this.config.obs.cameraSource;
      if (!source || !this.obsConnected() || !this.sceneReady) {
        // Direct virtual camera mode has no OBS source to freeze; the overlay
        // controller draws the effect over the live camera instead.
        screenshotFailed = true;
      } else {
        try {
          const shot = await withTimeout(
            this.manager.captureSourceScreenshot(source, this.config.obs.overlayWidth),
            SCREENSHOT_TIMEOUT_MS,
            'OBS screenshot',
          );
          if (typeof shot === 'string' && shot.startsWith('data:image/')) freezeDataUrl = shot;
          else screenshotFailed = true;
        } catch (error) {
          screenshotFailed = true;
          this.log(`[action] screenshot failed: ${errorText(error)}`);
        }
      }
      if (screenshotFailed && !options.allowMissingFreeze) {
        // Falling through without a freeze is the safe fallback: the effect is
        // drawn over the live camera, never by hiding it.
        this.log('[action] continuing without freeze; camera stays visible');
      }
    }

    const params = this.paramsFor(action, decision, options.extraParams);
    if (screenshotFailed) params.screenshotFailed = true;

    const prepared: PreparedCue = {
      cueId,
      action,
      fallback: decision.fallback,
      durationMs: decision.durationMs,
      params,
      freezeDataUrl,
      hasCleanPlate: this.cleanPlateExists(),
      cleanPlateUrl: cleanPlateUrlFor(this.port, this.token, this.cleanPlateVersion),
      bossName: action.id === 'boss-intro' ? String(params.bossName ?? this.config.bossName) : undefined,
      receivedAt: options.receivedAt ?? Date.now(),
    };

    const cue: OverlayCueMessage = {
      type: 'cue',
      id: cueId,
      actionId: action.id,
      number: action.number,
      durationMs: prepared.durationMs,
      params,
      hasCleanPlate: prepared.hasCleanPlate,
      cleanPlateUrl: prepared.cleanPlateUrl,
      ...(freezeDataUrl ? { freezeDataUrl } : {}),
      ...(prepared.bossName ? { bossName: prepared.bossName } : {}),
    };

    const ack = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        const pending = this.pendingPrepared.get(cueId);
        if (!pending) return;
        this.pendingPrepared.delete(cueId);
        resolve(false);
      }, PREPARED_TIMEOUT_MS);
      timer.unref?.();
      this.pendingPrepared.set(cueId, { resolve, timer });
    });
    if (!this.sendOverlay(cue)) {
      const pending = this.pendingPrepared.get(cueId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingPrepared.delete(cueId);
      }
      return { ok: false, reason: 'unavailable', message: 'The overlay page is not connected.' };
    }
    const ready = await ack;
    if (!ready) {
      this.sendOverlay({ type: 'stop', id: cueId, reason: 'prepare-failed' });
      return {
        ok: false,
        reason: 'unavailable',
        message: 'The overlay page did not answer in time. Press Reset camera view and try again.',
      };
    }
    return { ok: true, prepared };
  }

  private startGate(action: ActionSpec, prepared: PreparedCue): RunningAction {
    const gate = this.gate as unknown as {
      start(actionId: ActionId, opts: Record<string, unknown>): RunningAction;
    };
    return gate.start(action.id, {
      hasCleanPlate: prepared.hasCleanPlate,
      hasObs: true,
      hasOverlay: true,
      fallback: prepared.fallback,
      durationMs: prepared.durationMs,
    });
  }

  private startPrepared(prepared: PreparedCue): PlayResult {
    if (this.overlayClients.size === 0) {
      this.sendOverlay({ type: 'stop', id: prepared.cueId, reason: 'overlay-gone' });
      return {
        accepted: false,
        actionId: prepared.action.id,
        reason: 'unavailable',
        message: 'The overlay page disconnected. Press Reset camera view.',
      };
    }
    try {
      this.startGate(prepared.action, prepared);
    } catch (error) {
      this.sendOverlay({ type: 'stop', id: prepared.cueId, reason: 'gate-failed' });
      return {
        accepted: false,
        actionId: prepared.action.id,
        reason: 'blocked',
        message: errorText(error),
      };
    }

    this.activeOverlayId = prepared.cueId;
    this.activeReceivedAt = prepared.receivedAt;
    this.activeVisibleSent = false;
    const rawOffset = Number(prepared.params.overlayOffsetMs);
    const offsetMs = Math.min(500, Math.max(-500, Math.round(Number.isFinite(rawOffset) ? rawOffset : this.config.overlayOffsetMs)));
    const delay = Math.max(0, offsetMs);
    const advanceMs = Math.max(0, -offsetMs);
    const startAt = Date.now() + delay;
    this.sendOverlay({ type: 'start', id: prepared.cueId, startAt, ...(advanceMs > 0 ? { advanceMs } : {}) });
    this.clearActiveTimer();
    this.clearVisibleTimer();
    // Fallback when an older overlay page does not send the 'started' ack.
    this.visibleTimer = setTimeout(() => this.emitVisible(), 120 + delay);
    this.visibleTimer.unref?.();
    this.activeTimer = setTimeout(() => {
      if (this.activeOverlayId !== prepared.cueId) return;
      this.sendOverlay({ type: 'stop', id: prepared.cueId, reason: 'duration' });
      this.stopActive('duration', false);
    }, Math.max(1, prepared.durationMs - advanceMs) + delay + 250);
    this.activeTimer.unref?.();
    this.log(`[action] started ${prepared.action.id} (${prepared.durationMs} ms${prepared.fallback ? ', safe fallback' : ''})`);
    return {
      accepted: true,
      actionId: prepared.action.id,
      fallback: prepared.fallback,
      message: prepared.fallback
        ? `${prepared.action.name} started with the safe smoke fallback (no clean plate).`
        : `${prepared.action.name} started.`,
    };
  }

  private clearActiveTimer(): void {
    if (this.activeTimer) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
    this.clearVisibleTimer();
    this.activeVisibleSent = false;
  }

  private clearVisibleTimer(): void {
    if (this.visibleTimer) {
      clearTimeout(this.visibleTimer);
      this.visibleTimer = null;
    }
  }

  /** Emits one visible event per started action with the trigger-to-overlay latency. */
  private emitVisible(): void {
    if (this.activeVisibleSent || !this.activeOverlayId) return;
    const active = this.gate.active();
    if (!active) return;
    this.activeVisibleSent = true;
    this.clearVisibleTimer();
    const startedAt = Date.now();
    const receivedAt = this.activeReceivedAt || startedAt;
    const event: EngineVisibleEvent = {
      actionId: active.actionId,
      cueId: this.activeOverlayId,
      receivedAt,
      startedAt,
      latencyMs: Math.max(0, startedAt - receivedAt),
    };
    this.emit('visible', event);
  }

  private stopActive(reason: string, sendStop = true): void {
    this.clearActiveTimer();
    this.clearVisibleTimer();
    this.activeVisibleSent = false;
    const active = this.gate.active();
    if (active) {
      const gate = this.gate as unknown as { finish(actionId?: string, generation?: number): void };
      gate.finish(active.actionId, active.generation);
    }
    if (sendStop && this.activeOverlayId) {
      this.sendOverlay({ type: 'stop', id: this.activeOverlayId, reason });
    }
    if (this.activeOverlayId) {
      this.log(`[action] stopped ${this.activeOverlayId} (${reason})`);
    }
    this.activeOverlayId = null;
    this.emitSnapshot();
  }

  async playAction(
    actionId: string,
    opts: { withSound?: boolean } = {},
  ): Promise<PlayResult> {
    if (!isActionId(actionId)) {
      const result: PlayResult = { accepted: false, reason: 'unknown', message: 'That camera action does not exist.' };
      this.setLastResult(result);
      this.emitSnapshot();
      return result;
    }
    const action = actionById(actionId);
    if (!action) {
      const result: PlayResult = { accepted: false, actionId, reason: 'unknown', message: 'That camera action does not exist.' };
      this.setLastResult(result);
      this.emitSnapshot();
      return result;
    }
    if (!this.config.enabled) {
      const result: PlayResult = {
        accepted: false,
        actionId: action.id,
        reason: 'disabled',
        message: 'Camera FX is off. Turn it on first.',
      };
      this.setLastResult(result);
      this.emitSnapshot();
      return result;
    }

    const active = this.gate.active();
    const decision = this.gate.canPlay(action.id, {
      hasCleanPlate: this.cleanPlateExists(),
      hasObs: this.actionsAvailable(),
      hasOverlay: this.overlayClients.size > 0,
    });
    if (!decision.allowed) {
      const result: PlayResult = {
        accepted: false,
        actionId: action.id,
        reason: decision.reason,
        message: decision.message,
      };
      this.setLastResult(result);
      this.emitSnapshot();
      return result;
    }

    if (this.deckPreparing || this.pendingDeck.size > 0) {
      const result: PlayResult = {
        accepted: false,
        actionId: action.id,
        reason: 'busy',
        message: 'A deck action is being prepared. Try again in a moment.',
      };
      this.setLastResult(result);
      this.emitSnapshot();
      return result;
    }
    if (active) this.stopActive('restart', true);

    let preparedResult: PrepareResult;
    try {
      preparedResult = await this.prepareAction(action, decision, `ui-${randomUUID()}`);
    } catch (error) {
      preparedResult = { ok: false, reason: 'unavailable', message: errorText(error) };
    }
    if (!preparedResult.ok) {
      const result: PlayResult = {
        accepted: false,
        actionId: action.id,
        reason: preparedResult.reason,
        message: preparedResult.message,
      };
      this.setLastResult(result);
      this.emitSnapshot();
      return result;
    }

    const result = this.startPrepared(preparedResult.prepared);
    this.setLastResult(result);
    if (result.accepted && opts.withSound) {
      const binding = this.config.bindings.find((entry) => entry.actionId === action.id);
      if (binding) this.options.bridgeSend?.({ type: 'play-sound', soundId: binding.soundId });
    }
    this.emitSnapshot();
    return result;
  }

  async panic(): Promise<void> {
    this.clearActiveTimer();
    this.gate.panic();
    this.activeOverlayId = null;
    for (const pending of this.pendingPrepared.values()) {
      clearTimeout(pending.timer);
      pending.resolve(false);
    }
    this.pendingPrepared.clear();
    this.cancelAllPendingDeck();
    this.sendOverlay({ type: 'panic' });
    this.log('[action] panic: overlay cleared');
    this.emitSnapshot();
  }

  async reset(): Promise<HostSnapshot> {
    this.clearActiveTimer();
    this.gate.panic();
    this.activeOverlayId = null;
    this.failPendingPrepared();
    this.cancelAllPendingDeck();
    this.sendOverlay({ type: 'stop', reason: 'reset' });

    if (this.obsConnected() && this.config.enabled) {
      const ready = await this.ensureSetup();
      if (ready) {
        try {
          await this.manager.refreshBrowserSource(this.config.obs.overlayInputName);
        } catch (error) {
          this.log(`[reset] browser source refresh failed: ${errorText(error)}`);
        }
      }
    }
    if (this.obsConnected()) {
      try {
        this.obsStatus.virtualCam = await withTimeout(
          this.manager.getVirtualCamStatus(),
          1500,
          'Virtual camera status',
        );
      } catch (error) {
        this.log(`[reset] virtual camera status failed: ${errorText(error)}`);
      }
    }
    this.sendOverlay({
      type: 'assets',
      hasCleanPlate: this.cleanPlateExists(),
      cleanPlateVersion: this.cleanPlateVersion,
    });
    this.setLastResult({ accepted: true, message: 'Camera view reset. The camera is visible and the overlay is clear.' });
    this.emitSnapshot();
    return this.snapshot();
  }

  async captureCleanPlate(): Promise<HostSnapshot> {
    if (!this.obsConnected() || !this.sceneReady) {
      throw new Error('Connect OBS and prepare the SideTone Camera FX scene first.');
    }
    const source = this.config.obs.cameraSource;
    if (!source) throw new Error('No camera source is configured yet.');
    const dataUrl = await withTimeout(
      this.manager.captureSourceScreenshot(source, this.config.obs.overlayWidth),
      4000,
      'OBS camera screenshot',
    );
    const comma = dataUrl.indexOf(',');
    if (!dataUrl.startsWith('data:image/') || comma < 0) throw new Error('OBS returned no camera image.');
    const bytes = Buffer.from(dataUrl.slice(comma + 1), 'base64');
    if (!bytes.length) throw new Error('OBS returned an empty camera image.');

    const assets = path.join(this.homeDir, 'assets');
    await fsp.mkdir(assets, { recursive: true });
    await fsp.writeFile(path.join(assets, 'clean-plate.jpg'), bytes);
    this.config = normalizeConfig({
      ...this.config,
      cleanPlateFile: 'clean-plate.jpg',
    });
    this.persistConfig();
    this.gate.configure(this.config);
    this.cleanPlateVersion += 1;
    this.sendOverlay({
      type: 'assets',
      hasCleanPlate: true,
      cleanPlateVersion: this.cleanPlateVersion,
    });
    this.setLastResult({ accepted: true, message: 'Empty-room clean plate saved. Disappear actions are ready.' });
    this.log('[clean-plate] saved assets/clean-plate.jpg');
    this.emitSnapshot();
    return this.snapshot();
  }

  // ------------------------------------------------------------------ SideTone

  /**
   * Plays the camera action mapped to soundId (or the forced action for a test
   * trigger). Used by the SideTone extension runtime on a sound.play event.
   */
  async triggerSound(soundId: string, opts: TriggerSoundOptions = {}): Promise<PlayResult> {
    const receivedAt = opts.receivedAt ?? Date.now();
    const finish = (result: PlayResult): PlayResult => {
      this.setLastResult(result);
      this.emitSnapshot();
      return result;
    };
    if (typeof soundId !== 'string' || !soundId.trim()) {
      return finish({ accepted: false, reason: 'unknown', message: 'The sound id is missing.' });
    }
    let actionId: ActionId | undefined = opts.actionId;
    let bindingPreset: string | undefined;
    if (!actionId) {
      const binding = bindingForSound(this.config, soundId);
      if (!binding) {
        return finish({ accepted: false, reason: 'unbound', message: 'This sound has no camera effect.' });
      }
      actionId = binding.actionId;
      bindingPreset = binding.preset;
    }
    const action = actionById(actionId);
    if (!action) {
      return finish({ accepted: false, actionId, reason: 'unknown', message: 'That camera action does not exist.' });
    }
    if (!this.config.enabled) {
      return finish({ accepted: false, actionId: action.id, reason: 'disabled', message: 'Camera FX is off. Turn it on first.' });
    }

    const extra: Record<string, unknown> = { ...(bindingPreset ? { preset: bindingPreset } : {}), ...(opts.params ?? {}) };
    const gateExtra: { hideSeconds?: number; durationMs?: number } = {};
    const hideSeconds = Number(extra.hideSeconds);
    if (extra.hideSeconds !== undefined && Number.isFinite(hideSeconds)) gateExtra.hideSeconds = hideSeconds;
    const durationOverride = Number(extra.durationMs);
    if (extra.durationMs !== undefined && Number.isFinite(durationOverride)) gateExtra.durationMs = durationOverride;
    if (action.id === 'custom' && extra.durationMs === undefined) {
      const resolved = resolveCustomPreset(extra, this.config.presets ?? []);
      if (resolved.preset) gateExtra.durationMs = resolved.preset.durationMs;
    }

    const active = this.gate.active();
    const decision = this.gate.canPlay(action.id, {
      hasCleanPlate: this.cleanPlateExists(),
      hasObs: this.actionsAvailable(),
      hasOverlay: this.overlayClients.size > 0,
      ...gateExtra,
    });
    if (!decision.allowed) {
      return finish({ accepted: false, actionId: action.id, reason: decision.reason, message: decision.message });
    }
    if (this.deckPreparing || this.pendingDeck.size > 0) {
      return finish({
        accepted: false,
        actionId: action.id,
        reason: 'busy',
        message: 'Another camera action is being prepared. Try again in a moment.',
      });
    }
    if (active) this.stopActive('restart', true);

    let preparedResult: PrepareResult;
    try {
      preparedResult = await this.prepareAction(action, decision, 'sound-' + randomUUID(), {
        extraParams: extra,
        receivedAt,
      });
    } catch (error) {
      preparedResult = { ok: false, reason: 'unavailable', message: errorText(error) };
    }
    if (!preparedResult.ok) {
      return finish({
        accepted: false,
        actionId: action.id,
        reason: preparedResult.reason,
        message: preparedResult.message,
      });
    }
    const result = this.startPrepared(preparedResult.prepared);
    this.setLastResult(result);
    this.emitSnapshot();
    return result;
  }

}
