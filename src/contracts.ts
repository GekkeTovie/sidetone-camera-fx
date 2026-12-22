/**
 * Shared contracts for SideTone Camera FX.
 *
 * Pure types only. Every module (core, host, overlay, UI bridge) imports its
 * shapes from here, so a slice can be built and tested on its own.
 */
import type { EventEmitter } from 'node:events';

export type ActionId =
  | 'flashbang'
  | 'element-of-surprise'
  | 'naruto-disappear'
  | 'wood-log'
  | 'instant-transmission'
  | 'emergency-meeting'
  | 'za-warudo'
  | 'you-died'
  | 'fake-bsod'
  | 'rage-quit'
  | 'anime-power-up'
  | 'buffering'
  | 'censored'
  | 'shock-punch-in'
  | 'boss-intro'
  | 'togi-sunflower'
  | 'custom';

/** How an action is drawn and which inputs it needs. */
export type ActionClass = 'overlay' | 'flash' | 'freeze' | 'cleanplate';

/**
 * What happens when a trigger arrives while another camera action runs.
 * Short overlays restart; long actions ignore the second trigger.
 */
export type BusyPolicy = 'restart' | 'ignore';

export type ActionSpec = {
  id: ActionId;
  /** Position in the plan and in the UI (1..16). */
  number: number;
  name: string;
  short: string;
  description: string;
  durationMs: number;
  cooldownMs: number;
  /** Must be switched on explicitly by the user (flashbang). */
  optIn: boolean;
  /** Enabled after the user turns Camera FX on, unless optIn. */
  defaultEnabled: boolean;
  /** Needs an empty-room clean plate for the disappearance trick. */
  needsCleanPlate: boolean;
  /** Needs one live screenshot of the camera input. */
  needsScreenshot: boolean;
  /** Needs a sound in SideTone to be useful. */
  needsSound: boolean;
  busyPolicy: BusyPolicy;
  actionClass: ActionClass;
  /** Flash safety limits; only for the flashbang. */
  flashMaxOpacity?: number;
  flashPulses?: number;
  soundHint: string;
};

export type Binding = {
  soundId: string;
  actionId: ActionId;
  /** Preset code for Custom Effect bindings (companion config). */
  preset?: string;
};

/** A safe, user-made effect preset. Text is plain text; colours are #rrggbb only. */
export type CustomPreset = {
  id: string;
  name: string;
  text: string;
  subtext: string;
  style: 'banner' | 'badge' | 'green';
  background: 'dark' | 'green' | 'transparent';
  color: string;
  accent: string;
  durationMs: number;
  offsetMs: number;
};

export type ActionOverride = {
  enabled?: boolean;
  /** Instant Transmission: seconds the person stays hidden (2..8). */
  hideSeconds?: number;
  /** Boss Intro name card. */
  bossName?: string;
  /** Censored box, fractions of the camera frame (0..1). */
  censoredBox?: { x: number; y: number; w: number; h: number };
};

export type CameraFxConfig = {
  version: 1;
  enabled: boolean;
  obs: {
    url: string;
    scene: string;
    cameraSource: string;
    overlayInputName: string;
    overlayWidth: number;
    overlayHeight: number;
  };
  bindings: Binding[];
  presets: CustomPreset[];
  actionSettings: Partial<Record<ActionId, ActionOverride>>;
  flash: {
    /** 0..0.65; never above 65% white. */
    maxOpacity: number;
    /** 1..2 pulses. */
    pulses: number;
    /** At least 1200 ms between two flashes. */
    cooldownMs: number;
  };
  /** Global hard cap for any camera action. */
  maxDurationMs: number;
  /** Small visual timing calibration; positive starts the visual later. */
  overlayOffsetMs: number;
  /** File name inside the app data assets folder, or ''. */
  cleanPlateFile: string;
  autoStartVirtualCam: boolean;
  bossName: string;
};

export type CueBlockReason =
  | 'unknown'
  | 'unbound'
  | 'disabled'
  | 'blocked'
  | 'cooldown'
  | 'busy'
  | 'unavailable';

export type CueDecision =
  | { allowed: true; action: ActionSpec; fallback: boolean; durationMs: number }
  | { allowed: false; reason: CueBlockReason; message: string; action?: ActionSpec };

export type RunningAction = {
  actionId: ActionId;
  name: string;
  generation: number;
  startedAt: number;
  endsAt: number;
  fallback: boolean;
};

export type PlayResult = {
  accepted: boolean;
  actionId?: ActionId;
  reason?: CueBlockReason;
  message: string;
  fallback?: boolean;
};

/** OBS connection status shown in the UI and used by the host. */
export type ObsStatus = {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  message: string;
  obsWebSocketVersion?: string;
  obsVersion?: string;
  virtualCam?: boolean;
};

export type ObsSetupOptions = {
  scene: string;
  cameraSource: string;
  overlayInputName: string;
  overlayUrl: string;
  width: number;
  height: number;
};

export type ObsSetupResult = {
  sceneName: string;
  sceneCreated: boolean;
  cameraSource: string;
  cameraItemId: number;
  overlayInputName: string;
  overlayCreated: boolean;
  overlayItemId: number;
};

export interface ObsClientLike extends EventEmitter {
  readonly connected: boolean;
  connect(url: string, password?: string): Promise<void>;
  disconnect(): void;
  request<T = Record<string, unknown>>(
    requestType: string,
    requestData?: Record<string, unknown>,
  ): Promise<T>;
}

export type BridgeDeckCue = {
  type: 'deck-cue';
  id: string;
  soundId: string;
  control: string;
  at?: number;
};

export type BridgeDeckGo = { type: 'deck-go'; id: string };
export type BridgeDeckCancel = { type: 'deck-cancel'; id: string };
export type BridgeCueResult = {
  type: 'cue-result';
  id: string;
  accepted: boolean;
  /** unbound: normal sound, no effect. blocked: no sound. unavailable: normal sound. */
  reason?: 'unbound' | 'blocked' | 'unavailable';
};
export type BridgeWelcome = { type: 'welcome'; version: number; app?: string };
export type BridgePlaySound = { type: 'play-sound'; soundId: string };
export type BridgePanic = { type: 'panic' };
export type BridgeRequestState = { type: 'request-state' };

export type BridgeMessage =
  | BridgeDeckCue
  | BridgeDeckGo
  | BridgeDeckCancel
  | BridgeCueResult
  | BridgeWelcome
  | BridgePlaySound
  | BridgePanic
  | BridgeRequestState;

export type SidetoneSoundSummary = {
  id: string;
  name: string;
  emoji?: string;
  color?: string;
};

export type SidetoneDeckSummary = {
  pages: { name: string; keys: string[] }[];
  folders: { id: string; name: string; sounds: string[] }[];
  page: number;
  side: string[];
  encoders: string[];
};

export interface SidetoneClientLike extends EventEmitter {
  readonly connected: boolean;
  start(): void;
  stop(): void;
  send(message: BridgeMessage): void;
}

export type OverlayCueMessage = {
  type: 'cue';
  id: string;
  actionId: ActionId;
  number: number;
  durationMs: number;
  params: Record<string, unknown>;
  hasCleanPlate: boolean;
  cleanPlateUrl: string;
  freezeDataUrl?: string;
  bossName?: string;
};

export type OverlayStartMessage = {
  type: 'start';
  id: string;
  /** Epoch ms from the host clock; the overlay starts on the next frame after it. */
  startAt: number;
  /** Negative timing offsets skip this many ms into the effect so it hits sooner. */
  advanceMs?: number;
};

export type OverlayStopMessage = { type: 'stop'; id?: string; reason?: string };
export type OverlayPanicMessage = { type: 'panic' };

export type OverlayHostMessage =
  | OverlayCueMessage
  | OverlayStartMessage
  | OverlayStopMessage
  | OverlayPanicMessage
  | { type: 'assets'; hasCleanPlate: boolean; cleanPlateVersion: number };

export type OverlayClientMessage =
  | { type: 'hello'; role: 'overlay'; version: number }
  | { type: 'ready' }
  | { type: 'prepared'; id: string }
  | { type: 'started'; id: string }
  | { type: 'done'; id: string }
  | { type: 'error'; id?: string; message: string };

export type HostSnapshot = {
  enabled: boolean;
  obs: ObsStatus & {
    sceneReady: boolean;
    overlayInputName: string;
  };
  bridge: {
    status: 'disconnected' | 'connected';
    message: string;
  };
  overlay: {
    ready: boolean;
    clients: number;
  };
  active: RunningAction | null;
  lastResult: PlayResult & { at: number } | null;
  config: CameraFxConfig;
  hasCleanPlate: boolean;
  actions: (ActionSpec & { enabled: boolean })[];
  sounds: SidetoneSoundSummary[];
  deck: SidetoneDeckSummary | null;
  libraryLoaded: boolean;
};

/** Information shown in the About / Settings footer. */
/** Bundled OBS Virtual Camera DirectShow filter registration status. */
export type VcamStatus = {
  supported: boolean;
  installed: boolean;
  complete: boolean;
  dll64: string | null;
  dll32: string | null;
  dll64Exists: boolean;
  dll32Exists: boolean;
  directShow64: boolean;
  directShow32: boolean;
  target: string;
  admin?: boolean;
  error?: string;
};

export type VcamState = {
  status: VcamStatus;
  active: boolean;
  frames: number;
  width: number;
  height: number;
  fps: number;
  error: string | null;
};

export type AppInfo = {
  version: string;
  homeDir: string;
  overlayUrl: string;
  sidetoneDataDir: string;
  obsPasswordStorage: 'safeStorage' | 'session-only';
  platform: string;
};

/**
 * The API exposed by preload.ts as window.cameraFx.
 * Both the UI and the Electron shell implement this exact shape.
 */
export type CameraFxApi = {
  getSnapshot(): Promise<HostSnapshot>;
  /** Subscribe to host snapshots; returns an unsubscribe function. */
  onSnapshot(listener: (snapshot: HostSnapshot) => void): () => void;
  /** Subscribe to log lines; returns an unsubscribe function. */
  onLog(listener: (line: string) => void): () => void;
  updateConfig(patch: Partial<CameraFxConfig>): Promise<HostSnapshot>;
  playAction(actionId: ActionId, opts?: { withSound?: boolean }): Promise<PlayResult>;
  testSound(soundId: string): Promise<void>;
  panic(): Promise<void>;
  reset(): Promise<HostSnapshot>;
  captureCleanPlate(): Promise<HostSnapshot>;
  /** Save the password when given, then connect and return the fresh snapshot. */
  connectObs(password?: string): Promise<HostSnapshot>;
  saveObsPassword(password: string): Promise<{ storage: 'safeStorage' | 'session-only' }>;
  clearObsPassword(): Promise<void>;
  hasObsPassword(): Promise<boolean>;
  refreshSidetone(): Promise<HostSnapshot>;
  openOverlayPreview(): Promise<void>;
  openExternal(url: string): Promise<void>;
  getAppInfo(): Promise<AppInfo>;
  getVcamState(): Promise<VcamState>;
  refreshVcamStatus(): Promise<VcamState>;
  installVcam(): Promise<VcamState>;
  uninstallVcam(): Promise<VcamState>;
  startVirtualCam(): Promise<VcamState>;
  stopVirtualCam(): Promise<VcamState>;
};

// ============================================================================
// Extension contract (SideTone shell <-> SideTone Camera FX)
// ============================================================================

/** Permission names we ask the SideTone shell for (#21). */
export type ExtensionPermission = 'obs' | 'local-overlay';

/** Payload of the core `sound.play` event (#22 proposal, #23). */
export type SoundPlaySource = 'deck' | 'hotkey' | 'ui' | 'preview';
/** Exact payload emitted by SideTone for the confirmed `sound.play` event (#23). */
export type SoundPlayEvent = {
  type: 'sound.play';
  soundId: string;
  name: string;
  tags: string[];
  /** 0..1 */
  volume: number;
  source: SoundPlaySource;
  /** Epoch ms when the core started the sound. */
  timestamp: number;
};

/** Per-sound options, all optional and clamped before use. */
export type PerSoundActionOptions = {
  /** Flashbang strength 0..0.65. */
  flashOpacity?: number;
  /** Flashbang pulses 1..2. */
  flashPulses?: number;
  /** Instant Transmission hide time 2..8 seconds. */
  hideSeconds?: number;
  /** Boss Intro name card text (max 60 chars). */
  bossName?: string;
  /** Censored box in camera fractions 0..1. */
  censoredBox?: { x: number; y: number; w: number; h: number };
  /** Optional duration override in ms (100..15000, also capped by maxDurationMs). */
  durationMs?: number;
  /** Custom Effect: id of a saved preset in the extension data folder or companion config. */
  preset?: string;
  /** Optional per-sound visual timing offset in ms (-500..500). */
  overlayOffsetMs?: number;
  /** Internal draft preset used by the panel Test button before saving. */
  customPreset?: CustomPreset;
};

/** One per-sound choice, stored in extensions.json under the extension id + soundId. */
export type PerSoundChoice = {
  actionId: ActionId;
  options?: PerSoundActionOptions;
};

/** Flat extension-level settings, stored in extensions.json under the extension id. */
export type ExtensionSettings = {
  obsUrl: string;
  obsScene: string;
  cameraSource: string;
  overlayInputName: string;
  overlayWidth: number;
  overlayHeight: number;
  /** Local overlay port. 0 picks a free port. */
  overlayPort: number;
  /** Action the SideTone Test button runs when no sound choice is chosen for the test. */
  testAction: ActionId;
  /** Flashbang is opt-in (default false) with a photosensitivity warning. */
  flashbangEnabled: boolean;
  flashMaxOpacity: number;
  flashPulses: number;
  flashCooldownMs: number;
  maxDurationMs: number;
  overlayOffsetMs: number;
  cleanPlateFile: string;
  autoStartVirtualCam: boolean;
  bossName: string;
};

export type ExtensionStatusState = 'off' | 'ready' | 'needs_setup' | 'error';
export type ExtensionStatusCode =
  | 'OK'
  | 'OBS_NOT_CONNECTED'
  | 'OBS_AUTH_FAILED'
  | 'OVERLAY_PORT_IN_USE'
  | 'INVALID_CONFIG'
  | 'ASSET_MISSING'
  | 'PERMISSION_DENIED'
  | 'SHELL_ERROR';

export type ExtensionStatusDetail = {
  obs?: ObsStatus;
  overlay?: { url?: string; ready: boolean; clients: number };
  permissions?: Record<ExtensionPermission, boolean>;
  latencyMs?: number | null;
};

export type ExtensionStatusReport = {
  state: ExtensionStatusState;
  code?: ExtensionStatusCode;
  message: string;
  recoverable?: boolean;
  detail?: ExtensionStatusDetail;
};

export type ExtensionLogEntry = {
  at: number;
  source?: string;
  soundId?: string;
  soundName?: string;
  actionId?: ActionId;
  result: 'started' | 'blocked' | 'ignored' | 'error' | 'test' | 'info';
  message: string;
  latencyMs?: number;
  /** Epoch ms when the trigger arrived (sound.play timestamp or receipt). */
  triggerAt?: number;
};

/** Storage and event surface the SideTone shell provides to the extension. */
export interface ExtensionStoragePort {
  /** Folder for binary assets such as the clean plate. */
  readonly dataDir: string;
  getSettings(): Promise<Record<string, unknown> | null>;
  setSettings(settings: Record<string, unknown>): Promise<void>;
  getPerSound(): Promise<Record<string, PerSoundChoice>>;
  setPerSound(soundId: string, choice: PerSoundChoice | null): Promise<void>;
  onPerSoundChanged?(listener: (all: Record<string, PerSoundChoice>) => void): () => void;
  /** Local secrets (for example the OBS password). Never stored in soundpacks. */
  getSecret?(key: string): Promise<string | null> | string | null;
  setSecret?(key: string, value: string | null): Promise<void>;
}

export interface ExtensionPermissionsPort {
  has(permission: ExtensionPermission): boolean | Promise<boolean>;
}

export type SidetoneShellContext = {
  extension: { id: string; version: string; dir: string; dataDir?: string };
  shell?: { version?: string; platform?: string; userDataDir?: string };
  events: { on(event: 'sound.play', handler: (event: SoundPlayEvent) => void): () => void };
  storage: ExtensionStoragePort;
  permissions?: ExtensionPermissionsPort;
  reportStatus?(status: ExtensionStatusReport): void;
  log?(entry: ExtensionLogEntry): void;
  lifecycle?: { onDisable?(handler: () => void): () => void };
};

export type ExtensionActivation = {
  deactivate(): Promise<void> | void;
  getStatus(): ExtensionStatusReport;
  getLog(): ExtensionLogEntry[];
  testTrigger(input: { soundId?: string; actionId?: ActionId }): Promise<PlayResult>;
};

export type ExtensionEntry = {
  activate(context: SidetoneShellContext): Promise<ExtensionActivation>;
};

/** sidetone-extension.json (#22). */
export type ManifestPermission = { name: ExtensionPermission; reason: string };
export type ExtensionManifest = {
  id: string;
  name: string;
  version: string;
  description: string;
  icon: string;
  entry: string;
  panel?: string;
  permissions: ManifestPermission[];
  triggers: string[];
  sounds: 'any' | string[];
  settings: Record<string, unknown>;
  soundSettings?: Record<string, unknown>;
};

/** index.json (#22). */
export type ExtensionIndexEntry = {
  id: string;
  name: string;
  description: string;
  repo: string;
  releaseTag: string;
  asset: string;
  sha256: string;
};
export type ExtensionIndex = { schemaVersion: 1; extensions: ExtensionIndexEntry[] };

/** Panel slot protocol (#19): core hosts panel.html in a webview/iframe. */
export type PanelContext = {
  extensionId: string;
  version: string;
  sounds: SidetoneSoundSummary[];
  settings: ExtensionSettings;
  perSound: Record<string, PerSoundChoice>;
  schema: Record<string, unknown>;
  overlayUrl?: string;
};
export type PanelHostMessage =
  | { type: 'sidetone:context'; context: PanelContext }
  | { type: 'sidetone:data'; data: Partial<PanelContext> }
  | { type: 'sidetone:status'; status: ExtensionStatusReport; log: ExtensionLogEntry[] }
  | { type: 'sidetone:result'; result: PlayResult & { soundId?: string } };
export type PanelClientMessage =
  | { type: 'sidetone:ready' }
  | { type: 'sidetone:setPerSound'; soundId: string; choice: PerSoundChoice | null }
  | { type: 'sidetone:setSettings'; settings: Partial<ExtensionSettings> }
  | { type: 'sidetone:test'; soundId?: string; actionId?: ActionId }
  | { type: 'sidetone:captureCleanPlate' }
  | { type: 'sidetone:refreshSidetone' };

/** State the extension sends to its sandboxed host panel. */
export type HostPanelState = {
  version: string;
  status: ExtensionStatusReport;
  overlayUrl: string;
  hasPassword: boolean;
  testAction: ActionId;
  vcam?: VcamStatus | null;
  settings?: ExtensionSettings;
  presets?: CustomPreset[];
  activity?: ExtensionLogEntry[];
};

/** Result notice the extension sends to its sandboxed host panel. */
export type HostPanelNotice = {
  message: string;
  kind: 'ok' | 'error' | 'info';
};

/** Options for the shared engine (src/engine/camera-engine.ts). */
export type CameraEngineOptions = {
  /** Folder for assets, optional token file and (standalone) camera-effects.json. */
  homeDir: string;
  /** Folder that holds overlay.html, overlay.js, overlay.css, engine.js. */
  overlayDir: string;
  log?: (message: string) => void;
  obs?: ObsClientLike;
  port?: number;
  /** Connect OBS right away on start when the config is enabled. Default true. */
  autoConnect?: boolean;
  /** 'file': load/save camera-effects.json. 'memory': keep config in memory (extension mode). */
  configSource?: 'file' | 'memory';
  initialConfig?: Partial<CameraFxConfig>;
  /** Called when the engine itself changes config (camera picked, clean plate saved). */
  onConfigPersist?: (config: CameraFxConfig) => void;
  /** Standalone deck bridge output; the engine calls this for cue-result and play-sound. */
  bridgeSend?: (message: BridgeMessage) => void;
  /** Write <homeDir>/host.json. Default true. */
  writeHostFile?: boolean;
};

export type TriggerSoundOptions = {
  /** Per-sound overrides from extensions.json. */
  params?: Record<string, unknown>;
  /** Test trigger: force one action even when the sound is not mapped. */
  actionId?: ActionId;
  /** Epoch ms when the trigger arrived; used for latency. */
  receivedAt?: number;
  source?: string;
};

/** Emitted when the overlay reports that the effect is on screen. */
export type EngineVisibleEvent = {
  actionId: ActionId;
  cueId: string;
  receivedAt: number;
  startedAt: number;
  latencyMs: number;
};

export type HostOptions = {
  /** App data folder for camera-effects.json, assets, token file. */
  homeDir: string;
  /** Folder that holds overlay.html and overlay.js. */
  overlayDir: string;
  log?: (message: string) => void;
  /** Injectable for tests. Default: real ObsClient. */
  obs?: ObsClientLike;
  /** Injectable for tests. Default: real SidetoneClient. */
  sidetone?: SidetoneClientLike;
  /** Fixed port for tests; 0 or undefined picks a free port. */
  port?: number;
  /** Start OBS and SideTone connections right away. Default true. */
  autoConnect?: boolean;
};
