/**
 * Extension settings and per-sound choices.
 *
 * Everything in here is pure and defensive: values from extensions.json or the
 * panel are clamped so they can never exceed the flash safety limits, the
 * eight-second hide limit or the global fifteen-second action cap.
 */
import type {
  ActionId,
  CameraFxConfig,
  ExtensionSettings,
  PerSoundActionOptions,
  PerSoundChoice,
} from '../contracts.js';
import { ACTIONS, isActionId } from '../core/actions.js';
import { normalizePresetList } from '../core/presets.js';
import {
  FLASH_MAX_OPACITY,
  FLASH_MIN_COOLDOWN_MS,
  MAX_HIDE_SECONDS,
  MAX_MAX_DURATION_MS,
  MIN_HIDE_SECONDS,
  MIN_MAX_DURATION_MS,
} from '../core/config.js';

export const EXTENSION_ID = 'sidetone-camera-fx';
export const EXTENSION_VERSION = '0.6.0';
export const MIN_FLASH_OPACITY = 0.05;

export const DEFAULT_EXTENSION_SETTINGS: ExtensionSettings = {
  obsUrl: 'ws://127.0.0.1:4455',
  obsScene: 'SideTone Camera FX',
  cameraSource: '',
  overlayInputName: 'SideTone Camera FX Overlay',
  overlayWidth: 1280,
  overlayHeight: 720,
  overlayPort: 0,
  testAction: 'element-of-surprise',
  flashbangEnabled: false,
  flashMaxOpacity: FLASH_MAX_OPACITY,
  flashPulses: 2,
  flashCooldownMs: FLASH_MIN_COOLDOWN_MS,
  maxDurationMs: MAX_MAX_DURATION_MS,
  overlayOffsetMs: 0,
  cleanPlateFile: '',
  autoStartVirtualCam: false,
  bossName: 'STREAM BOSS',
};

type Loose = Record<string, unknown>;

function record(value: unknown): Loose {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Loose) : {};
}

function text(value: unknown, fallback: string, max = 200): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : fallback;
}

function plainText(value: unknown, fallback = '', max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : fallback;
}

function numberIn(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
}

function intIn(value: unknown, fallback: number, min: number, max: number): number {
  return Math.round(numberIn(value, fallback, min, max));
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function assetName(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const base = value.trim().replace(/\\/g, '/').split('/').pop() ?? '';
  if (!base || base === '.' || base === '..' || base.includes('..')) return '';
  return base.slice(0, 120);
}

/** Normalizes flat extension settings (stored in extensions.json). Never throws. */
export function normalizeExtensionSettings(input: unknown): ExtensionSettings {
  const raw = record(input);
  const d = DEFAULT_EXTENSION_SETTINGS;
  return {
    obsUrl: text(raw.obsUrl, d.obsUrl, 300),
    obsScene: text(raw.obsScene, d.obsScene, 80),
    cameraSource: plainText(raw.cameraSource, d.cameraSource, 120),
    overlayInputName: text(raw.overlayInputName, d.overlayInputName, 120),
    overlayWidth: intIn(raw.overlayWidth, d.overlayWidth, 320, 3840),
    overlayHeight: intIn(raw.overlayHeight, d.overlayHeight, 240, 2160),
    overlayPort: intIn(raw.overlayPort, d.overlayPort, 0, 65535),
    testAction: isActionId(raw.testAction) ? raw.testAction : d.testAction,
    flashbangEnabled: bool(raw.flashbangEnabled, d.flashbangEnabled),
    flashMaxOpacity: numberIn(raw.flashMaxOpacity, d.flashMaxOpacity, MIN_FLASH_OPACITY, FLASH_MAX_OPACITY),
    flashPulses: intIn(raw.flashPulses, d.flashPulses, 1, 2),
    flashCooldownMs: Math.round(
      numberIn(raw.flashCooldownMs, d.flashCooldownMs, FLASH_MIN_COOLDOWN_MS, 60000),
    ),
    maxDurationMs: intIn(raw.maxDurationMs, d.maxDurationMs, MIN_MAX_DURATION_MS, MAX_MAX_DURATION_MS),
    overlayOffsetMs: intIn(raw.overlayOffsetMs, d.overlayOffsetMs, -500, 500),
    cleanPlateFile: assetName(raw.cleanPlateFile, d.cleanPlateFile),
    autoStartVirtualCam: bool(raw.autoStartVirtualCam, d.autoStartVirtualCam),
    bossName: text(raw.bossName, d.bossName, 60),
  };
}

function normalizeBox(value: unknown): PerSoundActionOptions['censoredBox'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Loose;
  for (const key of ['x', 'y', 'w', 'h'] as const) {
    if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key] as number)) return undefined;
  }
  const x = Math.min(1, Math.max(0, raw.x as number));
  const y = Math.min(1, Math.max(0, raw.y as number));
  const w = Math.min(1, Math.max(0, raw.w as number));
  const h = Math.min(1, Math.max(0, raw.h as number));
  if (w <= 0 || h <= 0) return undefined;
  return { x, y, w, h };
}

/** Cleans per-sound options for one action. Unknown or irrelevant fields are dropped. */
export function normalizePerSoundOptions(actionId: ActionId, input: unknown): PerSoundActionOptions | undefined {
  const raw = record(input);
  const out: PerSoundActionOptions = {};
  if (typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs)) {
    out.durationMs = Math.round(Math.min(MAX_MAX_DURATION_MS, Math.max(100, raw.durationMs)));
  }
  if (actionId === 'flashbang') {
    if (typeof raw.flashOpacity === 'number' && Number.isFinite(raw.flashOpacity)) {
      out.flashOpacity = Math.min(FLASH_MAX_OPACITY, Math.max(MIN_FLASH_OPACITY, raw.flashOpacity));
    }
    if (typeof raw.flashPulses === 'number' && Number.isFinite(raw.flashPulses)) {
      out.flashPulses = Math.min(2, Math.max(1, Math.round(raw.flashPulses)));
    }
  }
  if (actionId === 'instant-transmission' && typeof raw.hideSeconds === 'number' && Number.isFinite(raw.hideSeconds)) {
    out.hideSeconds = Math.min(MAX_HIDE_SECONDS, Math.max(MIN_HIDE_SECONDS, Math.round(raw.hideSeconds)));
  }
  if (actionId === 'boss-intro' && typeof raw.bossName === 'string') {
    const name = raw.bossName.trim().slice(0, 60);
    if (name) out.bossName = name;
  }
  if (actionId === 'censored') {
    // Accept both the nested shape from extensions.json and the flat
    // censoredBox.x/y/w/h keys produced by the panel schema fields.
    let boxInput: unknown = raw.censoredBox;
    if (!boxInput) {
      const flat: Loose = {};
      for (const key of ['x', 'y', 'w', 'h'] as const) {
        if (typeof raw[`censoredBox.${key}`] === 'number') flat[key] = raw[`censoredBox.${key}`];
      }
      boxInput = flat;
    }
    const box = normalizeBox(boxInput);
    if (box) out.censoredBox = box;
  }
  if (actionId === 'custom') {
    const id = typeof raw.preset === 'string' ? raw.preset.trim().toLowerCase() : '';
    const valid = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ? id.slice(0, 40) : '';
    if (valid) out.preset = valid;
    if (raw.customPreset && typeof raw.customPreset === 'object') {
      out.customPreset = normalizePresetList([raw.customPreset])[0];
    }
  }
  if (typeof raw.overlayOffsetMs === 'number' && Number.isFinite(raw.overlayOffsetMs)) {
    out.overlayOffsetMs = Math.round(Math.min(500, Math.max(-500, raw.overlayOffsetMs)));
  }
  return Object.keys(out).length ? out : undefined;
}

/** Normalizes one per-sound choice. Returns null for an unknown action. */
export function normalizePerSoundChoice(input: unknown): PerSoundChoice | null {
  const raw = record(input);
  if (!isActionId(raw.actionId)) return null;
  const options = normalizePerSoundOptions(raw.actionId, raw.options);
  return options ? { actionId: raw.actionId, options } : { actionId: raw.actionId };
}

/**
 * Normalizes one per-sound choice from the real Sidetone contract (soundSettings
 * schema): flat `{ action, durationMs, flashOpacity, ... }`. Falls back to the
 * older `{ actionId, options }` shape so local/panel data keeps working.
 */
export function normalizeContractChoice(input: unknown): PerSoundChoice | null {
  const raw = record(input);
  if (typeof raw.action === 'string') {
    if (!isActionId(raw.action)) return null;
    const options = normalizePerSoundOptions(raw.action, raw);
    return options ? { actionId: raw.action, options } : { actionId: raw.action };
  }
  return normalizePerSoundChoice(raw);
}

/** Normalizes the whole per-sound map (soundId -> choice). Invalid entries are dropped. */
export function normalizePerSoundMap(input: unknown): Record<string, PerSoundChoice> {
  const raw = record(input);
  const out: Record<string, PerSoundChoice> = {};
  let count = 0;
  for (const [rawId, value] of Object.entries(raw)) {
    if (count >= 2000) break;
    const soundId = rawId.trim().slice(0, 200);
    if (!soundId) continue;
    const choice = normalizePerSoundChoice(value);
    if (!choice) continue;
    out[soundId] = choice;
    count += 1;
  }
  return out;
}

/** The soundId -> actionId bindings the shared engine expects. */
export function perSoundToBindings(perSound: Record<string, PerSoundChoice>): { soundId: string; actionId: ActionId }[] {
  return Object.entries(perSound).map(([soundId, choice]) => ({ soundId, actionId: choice.actionId }));
}

/** Builds an in-memory CameraFxConfig for the shared engine from extension data. */
export function settingsToConfig(
  settingsInput: unknown,
  perSoundInput: unknown,
  presetsInput: unknown = [],
): CameraFxConfig {
  const settings = normalizeExtensionSettings(settingsInput);
  const perSound = normalizePerSoundMap(perSoundInput);
  const presets = normalizePresetList(presetsInput);
  const actionSettings: CameraFxConfig['actionSettings'] = {};
  for (const action of ACTIONS) {
    actionSettings[action.id] = { enabled: action.optIn ? settings.flashbangEnabled : true };
  }
  return {
    version: 1,
    enabled: true,
    obs: {
      url: settings.obsUrl,
      scene: settings.obsScene,
      cameraSource: settings.cameraSource,
      overlayInputName: settings.overlayInputName,
      overlayWidth: settings.overlayWidth,
      overlayHeight: settings.overlayHeight,
    },
    bindings: perSoundToBindings(perSound),
    presets,
    actionSettings,
    flash: {
      maxOpacity: settings.flashMaxOpacity,
      pulses: settings.flashPulses,
      cooldownMs: settings.flashCooldownMs,
    },
    maxDurationMs: settings.maxDurationMs,
    overlayOffsetMs: settings.overlayOffsetMs,
    cleanPlateFile: settings.cleanPlateFile,
    autoStartVirtualCam: settings.autoStartVirtualCam,
    bossName: settings.bossName,
  };
}
