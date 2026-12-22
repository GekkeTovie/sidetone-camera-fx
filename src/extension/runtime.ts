/**
 * SideTone Camera FX extension runtime.
 *
 * Wraps the shared CameraEngine (overlay HTTP/WS server + OBS + actions) and
 * exposes the SideTone extension lifecycle: activate/deactivate, `sound.play`
 * handling, per-sound choices, permissions, status and the latency log.
 *
 * The runtime never starts a server or opens OBS unless both `obs` and
 * `local-overlay` are granted. Deactivation always panics the overlay and
 * closes the overlay server, overlay sockets and the OBS WebSocket.
 */
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import type {
  CameraEngineOptions,
  CameraFxConfig,
  CustomPreset,
  ExtensionActivation,
  ExtensionLogEntry,
  ExtensionPermission,
  ExtensionSettings,
  ExtensionStatusReport,
  HostSnapshot,
  PanelClientMessage,
  PerSoundChoice,
  PlayResult,
  SidetoneShellContext,
  SoundPlayEvent,
  TriggerSoundOptions,
} from '../contracts.js';
import { CameraEngine } from '../engine/camera-engine.js';
import { normalizePresetList } from '../core/presets.js';
import { EXTENSION_ID, normalizeExtensionSettings, normalizePerSoundChoice, normalizePerSoundMap, settingsToConfig } from './settings.js';
import { adaptShellContext, type ShellAdapter } from './shell-adapter.js';

type EngineLike = EventEmitter & {
  start(): Promise<{ port: number; token: string; overlayUrl: string }>;
  stop(): Promise<void>;
  connectObs(): Promise<HostSnapshot>;
  applyConfig(config: CameraFxConfig): void;
  triggerSound(soundId: string, options?: TriggerSoundOptions): Promise<PlayResult>;
  captureCleanPlate(): Promise<HostSnapshot>;
  panic(): Promise<void>;
  snapshot(): HostSnapshot;
  setObsPassword(password: string): void;
  getConfig(): CameraFxConfig;
};

export type EngineFactory = (options: CameraEngineOptions) => EngineLike;

export type RuntimeOptions = {
  /** Folder with overlay.html/overlay.js/overlay.css/engine.js. Default <packageRoot>/overlay. */
  overlayDir?: string;
  /** Injectable for tests; defaults to the real shared CameraEngine. */
  engineFactory?: EngineFactory;
  /** Custom effect presets loaded from the extension data folder or companion config. */
  presets?: CustomPreset[];
};

type AwaitingVisible = {
  actionId: string;
  triggerAt: number;
  receivedAt: number;
  entry?: ExtensionLogEntry;
};

const OBS_AUTH_PATTERN = /auth|password|wachtwoord|4009/i;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class CameraFxExtensionRuntime {
  private readonly shell: ShellAdapter;
  private readonly overlayDir: string;
  private readonly engineFactory: EngineFactory;
  private engine: EngineLike | null = null;
  private active = false;
  private disposed = false;
  private overlayUrl = '';
  private settings: ExtensionSettings;
  private perSound: Record<string, PerSoundChoice> = {};
  private presets: CustomPreset[] = [];
  private status: ExtensionStatusReport = {
    state: 'off',
    code: 'OK',
    message: 'Camera FX is off.',
  };
  private logEntries: ExtensionLogEntry[] = [];
  private lastLatencyMs: number | null = null;
  private unsubscribers: (() => void)[] = [];
  private awaiting: AwaitingVisible[] = [];
  private lastStatusKey = '';

  constructor(shell: ShellAdapter, options: RuntimeOptions = {}) {
    this.shell = shell;
    this.overlayDir = options.overlayDir ?? path.join(shell.packageRoot, 'overlay');
    this.engineFactory =
      options.engineFactory ??
      ((engineOptions: CameraEngineOptions) => new CameraEngine(engineOptions) as unknown as EngineLike);
    this.settings = normalizeExtensionSettings(null);
    this.presets = normalizePresetList(options.presets ?? []);
  }

  get isActive(): boolean {
    return this.active;
  }

  getStatus(): ExtensionStatusReport {
    return structuredClone(this.status);
  }

  getLog(): ExtensionLogEntry[] {
    return structuredClone(this.logEntries);
  }

  getOverlayUrl(): string {
    return this.overlayUrl;
  }

  // ------------------------------------------------------------------ activate

  async activate(): Promise<void> {
    if (this.active || this.disposed) return;
    const permissions = await this.shell.permissions();

    // Load settings and per-sound choices before touching any permission-gated
    // resource. A refused permission means: no port, no OBS, no events.
    try {
      this.settings = normalizeExtensionSettings(await this.shell.storage.getSettings());
      this.perSound = normalizePerSoundMap(await this.shell.storage.getPerSound());
    } catch (error) {
      this.setStatus({
        state: 'error',
        code: 'INVALID_CONFIG',
        message: `Could not read settings: ${errorText(error)}`,
        recoverable: true,
        detail: { permissions },
      });
      return;
    }

    if (!permissions.obs || !permissions['local-overlay']) {
      const missing: string[] = [];
      if (!permissions.obs) missing.push('OBS');
      if (!permissions['local-overlay']) missing.push('local overlay');
      this.setStatus({
        state: 'needs_setup',
        code: 'PERMISSION_DENIED',
        message: `Permission denied for: ${missing.join(' and ')}. Allow it in SideTone to enable Camera FX.`,
        recoverable: true,
        detail: { permissions },
      });
      return;
    }

    const engineOptions: CameraEngineOptions = {
      homeDir: this.shell.dataDir,
      overlayDir: this.overlayDir,
      port: this.settings.overlayPort || 0,
      log: (line) => this.logRaw(line),
      configSource: 'memory',
      initialConfig: settingsToConfig(this.settings, this.perSound, this.presets),
      autoConnect: false,
      writeHostFile: false,
      onConfigPersist: (config) => this.persistEngineConfig(config),
    };

    let engine: EngineLike;
    try {
      engine = this.engineFactory(engineOptions);
    } catch (error) {
      this.setStatus({
        state: 'error',
        code: 'SHELL_ERROR',
        message: `Could not start the camera engine: ${errorText(error)}`,
        recoverable: true,
        detail: { permissions },
      });
      return;
    }
    this.engine = engine;

    try {
      const password = await this.shell.storage.getSecret?.('obsPassword');
      if (typeof password === 'string' && password) engine.setObsPassword(password);
    } catch {
      /* a missing secret store is fine: OBS without a password still works */
    }

    try {
      const started = await engine.start();
      this.overlayUrl = started.overlayUrl;
    } catch (error) {
      const message = errorText(error);
      const portInUse = /EADDRINUSE|address already in use/i.test(message);
      this.setStatus({
        state: 'error',
        code: portInUse ? 'OVERLAY_PORT_IN_USE' : /config|invalid/i.test(message) ? 'INVALID_CONFIG' : 'SHELL_ERROR',
        message: portInUse
          ? 'The local overlay port is already in use. Close the other Camera FX instance and try again.'
          : `Could not start the overlay server: ${message}`,
        recoverable: true,
        detail: { permissions },
      });
      try {
        await engine.stop();
      } catch {
        /* ignore */
      }
      this.engine = null;
      return;
    }

    this.active = true;
    this.disposed = false;

    engine.on('visible', (event: { actionId: string; cueId: string; receivedAt: number; startedAt: number; latencyMs: number }) => {
      this.onVisible(event);
    });
    engine.on('snapshot', (snap: HostSnapshot) => {
      this.onEngineSnapshot(snap, permissions);
    });

    const unsubEvents = this.shell.onSoundPlay((event) => {
      void this.handleSoundPlay(event);
    });
    this.unsubscribers.push(unsubEvents);

    const unsubData = this.shell.storage.onPerSoundChanged?.((all) => {
      void this.onPerSoundChanged(all);
    });
    if (unsubData) this.unsubscribers.push(unsubData);

    const unsubDisable = this.shell.onDisable(() => {
      void this.deactivate();
    });
    this.unsubscribers.push(unsubDisable);

    // Guard against a deactivation that happened while we were starting.
    if (!this.active) return;
    await this.connectObsAndReport();
  }

  private async connectObsAndReport(): Promise<HostSnapshot | null> {
    if (!this.engine || !this.active) return null;
    let snap: HostSnapshot | null = null;
    try {
      snap = await this.engine.connectObs();
    } catch (error) {
      this.setStatus({
        state: 'error',
        code: 'OBS_NOT_CONNECTED',
        message: `OBS is not reachable: ${errorText(error)}`,
        recoverable: true,
        detail: { overlay: this.overlayDetail(), latencyMs: this.lastLatencyMs },
      });
      return null;
    }
    this.updateStatusFromSnapshot(snap, true);
    return snap;
  }

  private overlayDetail(): { url?: string; ready: boolean; clients: number } {
    const snap = this.engine?.snapshot();
    return {
      ...(this.overlayUrl ? { url: this.overlayUrl } : {}),
      ready: snap?.overlay.ready === true,
      clients: snap?.overlay.clients ?? 0,
    };
  }

  /** Maps an engine snapshot to the SideTone extension status (Ready / Needs setup / Error). */
  private updateStatusFromSnapshot(snap: HostSnapshot, force = false): void {
    if (!this.active) return;
    const obs = snap.obs;
    const overlay = {
      ...(this.overlayUrl ? { url: this.overlayUrl } : {}),
      ready: snap.overlay.ready,
      clients: snap.overlay.clients,
    };
    if (obs.status === 'connected' && snap.obs.sceneReady) {
      this.setStatus(
        {
          state: 'ready',
          code: 'OK',
          message: snap.overlay.ready
            ? 'Ready. OBS is connected and the overlay is active.'
            : 'Ready. OBS is connected; the Browser Source in OBS has not connected to the overlay yet.',
          recoverable: true,
          detail: { obs, overlay, latencyMs: this.lastLatencyMs },
        },
        force,
      );
      return;
    }
    if (obs.status === 'connected' && !snap.obs.sceneReady) {
      this.setStatus(
        {
          state: 'needs_setup',
          code: 'INVALID_CONFIG',
          message:
            'OBS is connected, but the scene "SideTone Camera FX" is not ready yet. Check the camera source in the settings.',
          recoverable: true,
          detail: { obs, overlay, latencyMs: this.lastLatencyMs },
        },
        force,
      );
      return;
    }
    const authFailed = obs.status === 'error' && OBS_AUTH_PATTERN.test(obs.message ?? '');
    this.setStatus(
      {
        state: 'error',
        code: authFailed ? 'OBS_AUTH_FAILED' : 'OBS_NOT_CONNECTED',
        message: authFailed
          ? 'OBS rejected the password. Check the OBS WebSocket password in SideTone.'
          : 'OBS is not connected. Start OBS and enable the WebSocket server on port 4455.',
        recoverable: true,
        detail: { obs, overlay, latencyMs: this.lastLatencyMs },
      },
      force,
    );
  }

  private onEngineSnapshot(snap: HostSnapshot, permissions: Record<ExtensionPermission, boolean>): void {
    if (!this.active) return;
    void permissions;
    // setStatus dedupes on the full status (including overlay ready flags), so
    // forwarding every snapshot keeps the shell detail view fresh without spam.
    if (snap.obs.status === 'connected' || snap.obs.status === 'disconnected' || snap.obs.status === 'error') {
      this.updateStatusFromSnapshot(snap);
    }
  }

  // --------------------------------------------------------------- sound events

  /** Handles one core `sound.play` event. Unmapped sounds do nothing. */
  async handleSoundPlay(
    event: SoundPlayEvent,
    internal: { test?: boolean; choice?: PerSoundChoice } = {},
  ): Promise<PlayResult> {
    if (!this.active || !this.engine) {
      return { accepted: false, reason: 'unavailable', message: 'Camera FX is off.' };
    }
    if (!event || event.type !== 'sound.play' || typeof event.soundId !== 'string' || !event.soundId.trim()) {
      const entry = this.pushLog({
        at: Date.now(),
        result: 'error',
        message: 'Invalid sound.play event: soundId is missing.',
      });
      this.shell.log(entry);
      return { accepted: false, reason: 'unknown', message: 'Invalid sound.play event.' };
    }
    const soundId = event.soundId.trim();
    const receivedAt = Date.now();
    const rawTimestamp = typeof event.timestamp === 'number' && Number.isFinite(event.timestamp) ? event.timestamp : null;
    const triggerAt = rawTimestamp !== null && rawTimestamp <= receivedAt + 1000 ? rawTimestamp : receivedAt;
    const source = event.source ?? 'ui';
    const choice = internal.choice ?? this.perSound[soundId];
    if (!choice) {
      const entry = this.pushLog({
        at: receivedAt,
        source,
        soundId,
        soundName: event.name,
        result: 'ignored',
        message: 'No camera action is mapped to this sound.',
        triggerAt,
      });
      this.shell.log(entry);
      return { accepted: false, reason: 'unbound', message: 'No camera action is mapped to this sound.' };
    }

    const ready = await this.ensureObsReady();
    if (!ready) {
      const entry = this.pushLog({
        at: Date.now(),
        source,
        soundId,
        soundName: event.name,
        actionId: choice.actionId,
        result: 'error',
        message: 'OBS is not connected; the camera action was not run.',
        triggerAt,
      });
      this.shell.log(entry);
      return { accepted: false, actionId: choice.actionId, reason: 'unavailable', message: 'OBS is not connected.' };
    }

    return this.dispatch(choice, {
      soundId,
      soundName: event.name,
      source,
      resultKind: internal.test ? 'test' : 'started',
      triggerAt,
      receivedAt,
      options: {
        params: (choice.options ?? {}) as Record<string, unknown>,
        receivedAt,
        source,
      },
    });
  }

  private async ensureObsReady(): Promise<boolean> {
    if (!this.engine || !this.active) return false;
    const snap = this.engine.snapshot();
    if (snap.obs.status === 'connected' && snap.obs.sceneReady) return true;
    try {
      const fresh = await this.engine.connectObs();
      if (fresh.obs.status === 'connected' && fresh.obs.sceneReady) {
        this.updateStatusFromSnapshot(fresh, true);
        return true;
      }
      this.updateStatusFromSnapshot(fresh, true);
    } catch {
      /* status was already reported */
    }
    return false;
  }

  private async dispatch(
    choice: PerSoundChoice,
    input: {
      soundId: string;
      soundName?: string;
      source: string;
      resultKind: ExtensionLogEntry['result'];
      triggerAt: number;
      receivedAt: number;
      options: TriggerSoundOptions;
    },
  ): Promise<PlayResult> {
    if (!this.engine || !this.active) {
      return { accepted: false, actionId: choice.actionId, reason: 'disabled', message: 'Camera FX is off.' };
    }
    const awaiting: AwaitingVisible = {
      actionId: choice.actionId,
      triggerAt: input.triggerAt,
      receivedAt: input.receivedAt,
    };
    this.awaiting.push(awaiting);

    let result: PlayResult;
    try {
      result = await this.engine.triggerSound(input.soundId, input.options);
    } catch (error) {
      result = {
        accepted: false,
        actionId: choice.actionId,
        reason: 'unavailable',
        message: `Action failed: ${errorText(error)}`,
      };
    }

    const now = Date.now();
    const entry: ExtensionLogEntry = {
      at: now,
      source: input.source,
      soundId: input.soundId,
      soundName: input.soundName,
      actionId: choice.actionId,
      result: result.accepted ? input.resultKind : result.reason === 'unavailable' ? 'error' : 'blocked',
      message: result.message || (result.accepted ? 'Action started.' : 'Action blocked.'),
      triggerAt: input.triggerAt,
    };
    awaiting.entry = entry;
    this.pushLog(entry);
    this.shell.log({ ...entry });

    if (!result.accepted) {
      this.awaiting = this.awaiting.filter((item) => item !== awaiting);
      if (result.reason === 'unavailable') {
        void this.connectObsAndReport();
      }
    } else {
      const alreadyVisible = this.lastVisible?.actionId === choice.actionId && this.lastVisible.startedAt >= input.triggerAt - 5;
      if (alreadyVisible && this.lastVisible) {
        entry.latencyMs = Math.max(0, this.lastVisible.startedAt - input.triggerAt);
        this.lastLatencyMs = entry.latencyMs;
        this.awaiting = this.awaiting.filter((item) => item !== awaiting);
        this.shell.log({ ...entry });
      }
    }
    return result;
  }

  private lastVisible: { actionId: string; startedAt: number } | null = null;

  private onVisible(event: { actionId: string; cueId: string; receivedAt: number; startedAt: number; latencyMs: number }): void {
    this.lastVisible = { actionId: event.actionId, startedAt: event.startedAt };
    // Prefer the latest awaiting entry for this action that started before this frame.
    let match: AwaitingVisible | undefined;
    for (let i = this.awaiting.length - 1; i >= 0; i -= 1) {
      const item = this.awaiting[i];
      if (item.actionId === event.actionId && event.startedAt >= item.triggerAt - 5) {
        match = item;
        break;
      }
    }
    if (!match) return;
    const latencyMs = Math.max(0, event.startedAt - match.triggerAt);
    this.lastLatencyMs = latencyMs;
    this.awaiting = this.awaiting.filter((item) => item !== match);
    if (match.entry) {
      match.entry.latencyMs = latencyMs;
      this.shell.log({ ...match.entry });
    }
    this.setStatus(
      {
        ...this.status,
        detail: {
          ...(this.status.detail ?? {}),
          ...(this.overlayUrl ? { overlay: this.overlayDetail() } : {}),
          latencyMs,
        },
      },
      true,
    );
  }

  // ----------------------------------------------------------------- test/log

  /** Test button: same path as a real trigger. Source is the confirmed `ui` value. */
  async testTrigger(input: { soundId?: string; actionId?: string }): Promise<PlayResult> {
    if (!this.active || !this.engine) {
      return { accepted: false, reason: 'disabled', message: 'Camera FX is off.' };
    }
    const soundId = typeof input?.soundId === 'string' ? input.soundId.trim() : '';
    const forcedAction = typeof input?.actionId === 'string' && input.actionId ? (input.actionId as PerSoundChoice['actionId']) : null;

    if (forcedAction) {
      const ready = await this.ensureObsReady();
      const receivedAt = Date.now();
      if (!ready) {
        const entry = this.pushLog({
          at: receivedAt,
          source: 'ui',
          soundId: soundId || undefined,
          actionId: forcedAction,
          result: 'error',
          message: 'OBS is not connected; the test action was not run.',
          triggerAt: receivedAt,
        });
        this.shell.log(entry);
        return { accepted: false, actionId: forcedAction, reason: 'unavailable', message: 'OBS is not connected.' };
      }
      const choice: PerSoundChoice = {
        actionId: forcedAction,
        ...(soundId && this.perSound[soundId]?.options ? { options: this.perSound[soundId].options } : {}),
      };
      return this.dispatch(choice, {
        soundId: soundId || `test:${forcedAction}`,
        soundName: soundId ? undefined : 'Test trigger',
        source: 'ui',
        resultKind: 'test',
        triggerAt: receivedAt,
        receivedAt,
        options: {
          actionId: forcedAction,
          params: (choice.options ?? {}) as Record<string, unknown>,
          receivedAt,
          source: 'ui',
        },
      });
    }

    if (!soundId) {
      return { accepted: false, reason: 'unknown', message: 'Choose a sound or an action to test first.' };
    }
    return this.handleSoundPlay(
      {
        type: 'sound.play',
        soundId,
        name: 'Test trigger',
        tags: [],
        volume: 1,
        source: 'ui',
        timestamp: Date.now(),
      },
      { test: true },
    );
  }

  /** Runs a concrete choice once (used by the panel Test button for draft presets). */
  async testChoice(choice: PerSoundChoice): Promise<PlayResult> {
    if (!this.active || !this.engine) {
      return { accepted: false, actionId: choice?.actionId, reason: 'disabled', message: 'Camera FX is off.' };
    }
    const clean = normalizePerSoundChoice(choice);
    if (!clean) return { accepted: false, reason: 'unknown', message: 'That camera action does not exist.' };
    const ready = await this.ensureObsReady();
    const receivedAt = Date.now();
    if (!ready) {
      const entry = this.pushLog({
        at: receivedAt,
        source: 'ui',
        actionId: clean.actionId,
        result: 'error',
        message: 'OBS is not connected; the test action was not run.',
        triggerAt: receivedAt,
      });
      this.shell.log(entry);
      return { accepted: false, actionId: clean.actionId, reason: 'unavailable', message: 'OBS is not connected.' };
    }
    return this.dispatch(clean, {
      soundId: `test:${clean.actionId}`,
      soundName: 'Test trigger',
      source: 'ui',
      resultKind: 'test',
      triggerAt: receivedAt,
      receivedAt,
      options: {
        actionId: clean.actionId,
        params: (clean.options ?? {}) as Record<string, unknown>,
        receivedAt,
        source: 'ui',
      },
    });
  }

  /** Replaces the preset list in memory and applies it to the shared engine. */
  setPresets(presets: CustomPreset[]): void {
    this.presets = normalizePresetList(presets);
    this.applyConfig();
  }

  // ------------------------------------------------------------------- panel

  /** Panel editor messages (#19). The shell forwards postMessage payloads here. */
  async handlePanelMessage(message: PanelClientMessage): Promise<PlayResult | void> {
    if (!message || typeof message !== 'object') return;
    switch (message.type) {
      case 'sidetone:setPerSound': {
        const soundId = typeof message.soundId === 'string' ? message.soundId.trim() : '';
        if (!soundId) return;
        const clean = message.choice ? normalizePerSoundChoice(message.choice) : null;
        await this.shell.storage.setPerSound(soundId, clean);
        if (clean) this.perSound[soundId] = clean;
        else delete this.perSound[soundId];
        this.applyConfig();
        return;
      }
      case 'sidetone:setSettings': {
        const merged = normalizeExtensionSettings({ ...this.settings, ...(message.settings ?? {}) });
        await this.shell.storage.setSettings(merged as unknown as Record<string, unknown>);
        this.settings = merged;
        this.applyConfig();
        if (this.engine) {
          const snap = this.engine.snapshot();
          if (snap.obs.status !== 'connected' || !snap.obs.sceneReady) await this.connectObsAndReport();
        }
        return;
      }
      case 'sidetone:test':
        return this.testTrigger({
          ...(typeof message.soundId === 'string' ? { soundId: message.soundId } : {}),
          ...(typeof message.actionId === 'string' ? { actionId: message.actionId } : {}),
        });
      case 'sidetone:captureCleanPlate':
        await this.captureCleanPlate();
        return;
      case 'sidetone:refreshSidetone':
        this.logRaw('[shell] refresh Sidetone requested by panel');
        return;
      default:
        return;
    }
  }

  async captureCleanPlate(): Promise<void> {
    if (!this.active || !this.engine) throw new Error('Camera FX is off.');
    await this.engine.captureCleanPlate();
  }

  /** Applies a new OBS password from the host secret store and reconnects OBS. */
  async updateObsPassword(password: string): Promise<void> {
    if (this.engine) this.engine.setObsPassword(password ?? '');
    if (this.active) await this.connectObsAndReport();
  }

  // ------------------------------------------------------------------ config

  private applyConfig(): void {
    if (!this.engine || !this.active) return;
    this.engine.applyConfig(settingsToConfig(this.settings, this.perSound, this.presets));
  }

  private persistEngineConfig(config: CameraFxConfig): void {
    if (!config) return;
    const next = normalizeExtensionSettings({
      ...this.settings,
      cameraSource: config.obs.cameraSource,
      cleanPlateFile: config.cleanPlateFile,
    });
    this.settings = next;
    void Promise.resolve(this.shell.storage.setSettings(next as unknown as Record<string, unknown>)).catch(() => undefined);
  }

  private async onPerSoundChanged(all: Record<string, PerSoundChoice>): Promise<void> {
    if (!this.active) return;
    this.perSound = normalizePerSoundMap(all);
    this.applyConfig();
  }

  // ------------------------------------------------------------------ deactivate

  async deactivate(): Promise<void> {
    if (this.disposed && !this.active) return;
    this.active = false;
    for (const unsubscribe of this.unsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch {
        /* ignore */
      }
    }
    this.awaiting = [];
    this.lastVisible = null;
    const engine = this.engine;
    this.engine = null;
    if (engine) {
      try {
        await engine.panic();
      } catch {
        /* ignore */
      }
      try {
        await engine.stop();
      } catch {
        /* ignore */
      }
    }
    this.overlayUrl = '';
    this.disposed = true;
    this.setStatus(
      { state: 'off', code: 'OK', message: 'Camera FX is off.' },
      true,
    );
  }

  // -------------------------------------------------------------------- status

  private setStatus(status: ExtensionStatusReport, force = false): void {
    const normalized: ExtensionStatusReport = {
      state: status.state,
      ...(status.code ? { code: status.code } : {}),
      message: status.message,
      ...(status.recoverable !== undefined ? { recoverable: status.recoverable } : {}),
      ...(status.detail ? { detail: { ...status.detail } } : {}),
    };
    this.status = normalized;
    const key = JSON.stringify(normalized);
    if (!force && key === this.lastStatusKey) return;
    this.lastStatusKey = key;
    this.shell.reportStatus(structuredClone(normalized));
  }

  private pushLog(entry: ExtensionLogEntry): ExtensionLogEntry {
    this.logEntries.push(entry);
    if (this.logEntries.length > 20) this.logEntries.splice(0, this.logEntries.length - 20);
    return entry;
  }

  private logRaw(line: string): void {
    this.shell.log({
      at: Date.now(),
      result: 'info',
      message: String(line).slice(0, 300),
    });
  }
}

/** Factory used by the extension entry and tests. */
export function createCameraFxExtension(
  context: SidetoneShellContext,
  options: RuntimeOptions = {},
): CameraFxExtensionRuntime {
  const shell = adaptShellContext(context);
  return new CameraFxExtensionRuntime(shell, options);
}

/** Activation wrapper that matches `ExtensionEntry.activate`. */
export async function activateCameraFxExtension(
  context: SidetoneShellContext,
  options: RuntimeOptions = {},
): Promise<ExtensionActivation> {
  const runtime = createCameraFxExtension(context, options);
  await runtime.activate();
  return {
    deactivate: () => runtime.deactivate(),
    getStatus: () => runtime.getStatus(),
    getLog: () => runtime.getLog(),
    testTrigger: (input) => runtime.testTrigger(input),
  };
}

export { EXTENSION_ID };
