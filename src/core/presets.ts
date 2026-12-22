/**
 * User-made effect presets for the Custom Effect action.
 *
 * Everything is pure and defensive: text is stripped of control characters and
 * kept as plain text, colours must be #rrggbb and numbers are clamped. The
 * overlay draws these values with Canvas 2D only, never as HTML or CSS.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CustomPreset } from '../contracts.js';

export const PRESETS_FILE = 'camera-fx-presets.json';
export const MAX_PRESETS = 40;
export const CHROMA_GREEN = '#00b140';

export const DEFAULT_CUSTOM_PRESET: CustomPreset = {
  id: 'my-effect',
  name: 'My effect',
  text: 'STREAM MOMENT',
  subtext: '',
  style: 'banner',
  background: 'dark',
  color: '#fff3d6',
  accent: '#f2a43a',
  durationMs: 2200,
  offsetMs: 0,
};

/** Example presets shown in the panel; they are copied into the data folder on save. */
export const PRESET_TEMPLATES: CustomPreset[] = [
  {
    id: 'green-screen-pop',
    name: 'Green screen pop',
    text: 'GREEN SCREEN',
    subtext: '',
    style: 'green',
    background: 'green',
    color: '#ffffff',
    accent: '#07130d',
    durationMs: 2000,
    offsetMs: 0,
  },
  {
    id: 'stream-banner',
    name: 'Stream banner',
    text: 'NOW PLAYING',
    subtext: 'A new moment starts',
    style: 'banner',
    background: 'dark',
    color: '#fff3d6',
    accent: '#f2a43a',
    durationMs: 2200,
    offsetMs: 0,
  },
  {
    id: 'gold-lower-third',
    name: 'Gold lower third',
    text: 'HELLO CHAT',
    subtext: 'Thanks for watching',
    style: 'badge',
    background: 'transparent',
    color: '#fff7e6',
    accent: '#ffb347',
    durationMs: 2600,
    offsetMs: 0,
  },
];

type Loose = Record<string, unknown>;

function record(value: unknown): Loose {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Loose) : {};
}

function cleanText(value: unknown, fallback: string, max: number): string {
  if (typeof value !== 'string') return fallback;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, max) : fallback;
}

function cleanOptionalText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function normalizeHex(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const text = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) {
    return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`;
  }
  return fallback;
}

export function slugifyPresetId(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function cleanId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const id = value.trim().toLowerCase();
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ? id.slice(0, 40) : '';
}

function intIn(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Normalizes one preset from the panel or a data file. Never throws. */
export function normalizeCustomPreset(input: unknown): CustomPreset | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Loose;
  const name = cleanText(raw.name, DEFAULT_CUSTOM_PRESET.name, 40);
  const id = cleanId(raw.id) || slugifyPresetId(name) || DEFAULT_CUSTOM_PRESET.id;
  const style = raw.style === 'badge' || raw.style === 'green' || raw.style === 'banner' ? raw.style : 'banner';
  const rawBackground =
    raw.background === 'dark' || raw.background === 'green' || raw.background === 'transparent'
      ? raw.background
      : style === 'green'
        ? 'green'
        : 'dark';
  // A green-style preset always uses the exact chroma key background.
  const background = style === 'green' ? 'green' : rawBackground;
  return {
    id,
    name,
    text: cleanOptionalText(raw.text, 48),
    subtext: cleanOptionalText(raw.subtext, 80),
    style,
    background,
    color: normalizeHex(raw.color, DEFAULT_CUSTOM_PRESET.color),
    accent: normalizeHex(raw.accent, DEFAULT_CUSTOM_PRESET.accent),
    durationMs: intIn(raw.durationMs, DEFAULT_CUSTOM_PRESET.durationMs, 300, 15000),
    offsetMs: intIn(raw.offsetMs, DEFAULT_CUSTOM_PRESET.offsetMs, -500, 500),
  };
}

/** Normalizes a preset list, caps the count and keeps the first preset per id. */
export function normalizePresetList(input: unknown): CustomPreset[] {
  if (!Array.isArray(input)) return [];
  const out: CustomPreset[] = [];
  const seen = new Set<string>();
  for (const entry of input) {
    if (out.length >= MAX_PRESETS) break;
    const preset = normalizeCustomPreset(entry);
    if (!preset || seen.has(preset.id)) continue;
    seen.add(preset.id);
    out.push(preset);
  }
  return out;
}

/** Picks a unique id when the desired one is already taken. */
export function uniquePresetId(desiredId: string, presets: CustomPreset[], exceptId = ''): string {
  const base = slugifyPresetId(desiredId) || DEFAULT_CUSTOM_PRESET.id;
  const taken = new Set(presets.filter((preset) => preset.id !== exceptId).map((preset) => preset.id));
  if (!taken.has(base)) return base;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base.slice(0, 36)}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, 32)}-${Date.now().toString(36)}`;
}

/** Values the overlay draws for a Custom Effect cue. */
export function presetToParams(preset: CustomPreset, found = true): Record<string, unknown> {
  return {
    id: preset.id,
    name: preset.name,
    text: preset.text,
    subtext: preset.subtext,
    style: preset.style,
    background: preset.style === 'green' ? 'green' : preset.background,
    color: preset.color,
    accent: preset.accent,
    durationMs: preset.durationMs,
    offsetMs: preset.offsetMs,
    found,
  };
}

export function missingPresetParams(presetId = ''): Record<string, unknown> {
  return {
    id: presetId,
    name: 'Preset missing',
    text: presetId ? `Preset "${presetId}" was not found` : 'Choose a saved preset',
    subtext: 'Open Camera FX in SideTone, or pick Custom Effect and enter a preset code.',
    style: 'banner',
    background: 'dark',
    color: '#fff3d6',
    accent: '#e24b50',
    durationMs: 2200,
    offsetMs: 0,
    found: false,
  };
}

/** Resolves the values for a custom cue from an inline draft, config presets or a missing-preset card. */
export function resolveCustomPreset(
  override: Loose,
  presets: CustomPreset[],
): { preset: CustomPreset | null; params: Record<string, unknown> } {
  const inline = override.customPreset ? normalizeCustomPreset(override.customPreset) : null;
  if (inline) return { preset: inline, params: presetToParams(inline, true) };
  const requested = typeof override.preset === 'string' ? override.preset.trim().toLowerCase() : '';
  const preset = requested ? presets.find((entry) => entry.id === requested) ?? null : presets[0] ?? null;
  if (preset) return { preset, params: presetToParams(preset, true) };
  return { preset: null, params: missingPresetParams(requested) };
}

export function presetsPath(dataDir: string): string {
  return path.join(dataDir, PRESETS_FILE);
}

/** Reads saved presets; a missing or broken file gives an empty list. */
export function loadPresets(dataDir: string): CustomPreset[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(presetsPath(dataDir), 'utf8')) as unknown;
    const raw = record(parsed);
    return normalizePresetList(Array.isArray(raw.presets) ? raw.presets : parsed);
  } catch {
    return [];
  }
}

/** Writes the preset list atomically as `{ version: 1, presets: [...] }`. */
export function savePresets(dataDir: string, presets: CustomPreset[]): CustomPreset[] {
  const clean = normalizePresetList(presets);
  fs.mkdirSync(dataDir, { recursive: true });
  const file = presetsPath(dataDir);
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ version: 1, presets: clean }, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, file);
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* the temp file may not exist */
    }
    throw error;
  }
  return clean;
}
