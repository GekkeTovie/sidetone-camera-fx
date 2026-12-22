/**
 * Config for SideTone Camera FX: defaults, strict normalization and an atomic save.
 *
 * A hand-edited or older file must never be able to push the flashbang above
 * 65% white, add pulses, or set a hidden duration above eight seconds.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  ActionId,
  ActionOverride,
  Binding,
  CameraFxConfig,
} from '../contracts.js';
import { ACTIONS, actionById, isActionId } from './actions.js';
import { normalizePresetList } from './presets.js';

export const FLASH_MAX_OPACITY = 0.65;
export const FLASH_MIN_COOLDOWN_MS = 1200;
export const MIN_MAX_DURATION_MS = 1000;
export const MAX_MAX_DURATION_MS = 15000;
export const MIN_HIDE_SECONDS = 2;
export const MAX_HIDE_SECONDS = 8;

export const DEFAULT_CONFIG: CameraFxConfig = {
  version: 1,
  enabled: false,
  obs: {
    url: 'ws://127.0.0.1:4455',
    scene: 'SideTone Camera FX',
    cameraSource: '',
    overlayInputName: 'SideTone Camera FX Overlay',
    overlayWidth: 1280,
    overlayHeight: 720,
  },
  bindings: [],
  presets: [],
  actionSettings: {},
  flash: {
    maxOpacity: FLASH_MAX_OPACITY,
    pulses: 2,
    cooldownMs: FLASH_MIN_COOLDOWN_MS,
  },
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

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function str(value: unknown, fallback: string, max = 200): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : fallback;
}

function plainStr(value: unknown, fallback = '', max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : fallback;
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function intIn(value: unknown, fallback: number, min: number, max: number): number {
  const n = Math.round(num(value, fallback));
  return Math.min(max, Math.max(min, n));
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, num(value, fallback)));
}

function cleanAssetName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const base = value.trim().replace(/\\/g, '/').split('/').pop() ?? '';
  if (!base || base === '.' || base === '..' || base.includes('..')) return '';
  return base.slice(0, 120);
}

function normalizeBox(value: unknown): ActionOverride['censoredBox'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Loose;
  const keys = ['x', 'y', 'w', 'h'] as const;
  for (const key of keys) {
    if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key] as number)) return undefined;
  }
  const x = Math.min(1, Math.max(0, raw.x as number));
  const y = Math.min(1, Math.max(0, raw.y as number));
  const w = Math.min(1, Math.max(0, raw.w as number));
  const h = Math.min(1, Math.max(0, raw.h as number));
  if (w <= 0 || h <= 0) return undefined;
  return { x, y, w, h };
}

function normalizeOverride(value: unknown): ActionOverride | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Loose;
  const out: ActionOverride = {};
  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
  if (typeof raw.hideSeconds === 'number' && Number.isFinite(raw.hideSeconds)) {
    out.hideSeconds = Math.min(MAX_HIDE_SECONDS, Math.max(MIN_HIDE_SECONDS, raw.hideSeconds));
  }
  if (typeof raw.bossName === 'string') {
    const name = raw.bossName.trim().slice(0, 60);
    if (name) out.bossName = name;
  }
  const box = normalizeBox(raw.censoredBox);
  if (box) out.censoredBox = box;
  return Object.keys(out).length ? out : null;
}

function normalizeBindings(value: unknown): Binding[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: Binding[] = [];
  for (const entry of value.slice(0, 500)) {
    const raw = record(entry);
    const soundId = typeof raw.soundId === 'string' ? raw.soundId.trim().slice(0, 200) : '';
    if (!soundId || seen.has(soundId)) continue;
    if (!isActionId(raw.actionId)) continue;
    seen.add(soundId);
    const presetRaw = typeof raw.preset === 'string' ? raw.preset.trim() : '';
    const preset = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(presetRaw) ? presetRaw.toLowerCase().slice(0, 40) : '';
    out.push({ soundId, actionId: raw.actionId, ...(preset ? { preset } : {}) });
  }
  return out;
}

function normalizeActionSettings(value: unknown): Partial<Record<ActionId, ActionOverride>> {
  const raw = record(value);
  const out: Partial<Record<ActionId, ActionOverride>> = {};
  for (const action of ACTIONS) {
    const override = normalizeOverride(raw[action.id]);
    if (override) out[action.id] = override;
  }
  return out;
}

/** A clean config from anything on disk or from the page. Never throws. */
export function normalizeConfig(input: unknown): CameraFxConfig {
  const raw = record(input);
  const obs = record(raw.obs);
  const flash = record(raw.flash);
  const defaults = DEFAULT_CONFIG;

  const enabled = bool(raw.enabled, defaults.enabled);
  const maxDurationMs = intIn(
    raw.maxDurationMs,
    defaults.maxDurationMs,
    MIN_MAX_DURATION_MS,
    MAX_MAX_DURATION_MS,
  );
  const overlayOffsetMs = intIn(raw.overlayOffsetMs, defaults.overlayOffsetMs, -500, 500);

  return {
    version: 1,
    enabled,
    obs: {
      url: str(obs.url, defaults.obs.url, 300),
      scene: str(obs.scene, defaults.obs.scene, 80),
      cameraSource: plainStr(obs.cameraSource, defaults.obs.cameraSource, 120),
      overlayInputName: str(obs.overlayInputName, defaults.obs.overlayInputName, 120),
      overlayWidth: intIn(obs.overlayWidth, defaults.obs.overlayWidth, 320, 3840),
      overlayHeight: intIn(obs.overlayHeight, defaults.obs.overlayHeight, 240, 2160),
    },
    bindings: normalizeBindings(raw.bindings),
    presets: normalizePresetList(raw.presets),
    actionSettings: normalizeActionSettings(raw.actionSettings),
    flash: {
      maxOpacity: clamp(flash.maxOpacity, defaults.flash.maxOpacity, 0, FLASH_MAX_OPACITY),
      pulses: intIn(flash.pulses, defaults.flash.pulses, 1, 2),
      cooldownMs: Math.max(FLASH_MIN_COOLDOWN_MS, Math.round(num(flash.cooldownMs, defaults.flash.cooldownMs))),
    },
    maxDurationMs,
    overlayOffsetMs,
    cleanPlateFile: cleanAssetName(raw.cleanPlateFile),
    autoStartVirtualCam: bool(raw.autoStartVirtualCam, defaults.autoStartVirtualCam),
    bossName: str(raw.bossName, defaults.bossName, 60),
  };
}

export function configPath(homeDir: string): string {
  return path.join(homeDir, 'camera-effects.json');
}

/** Reads the config; a missing or broken file gives clean defaults. */
export function loadConfig(homeDir: string): CameraFxConfig {
  try {
    const text = fs.readFileSync(configPath(homeDir), 'utf8');
    return normalizeConfig(JSON.parse(text));
  } catch {
    return normalizeConfig(DEFAULT_CONFIG);
  }
}

/** Writes the whole normalized config in one atomic rename. */
export function saveConfig(homeDir: string, config: CameraFxConfig): void {
  const clean = normalizeConfig(config);
  fs.mkdirSync(homeDir, { recursive: true });
  const file = configPath(homeDir);
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(clean, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, file);
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* the temp file may not exist */
    }
    throw error;
  }
}

/** Action spec for an id, or undefined. Re-exported here for config consumers. */
export { actionById };
