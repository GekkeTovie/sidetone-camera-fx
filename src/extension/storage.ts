/**
 * Local extension storage.
 *
 * SideTone owns extensions.json in the real shell. This file storage is the
 * standalone/fallback implementation with the same layout, so the companion
 * and the extension use one data model:
 *
 * {
 *   "schemaVersion": 1,
 *   "extensions": {
 *     "sidetone-camera-fx": {
 *       "enabled": true,
 *       "installedVersion": "0.1.0",
 *       "permissions": { "obs": true, "local-overlay": true },
 *       "settings": { ...ExtensionSettings },
 *       "perSound": { "<soundId>": { "actionId": "...", "options": { ... } } },
 *       "secrets": { "obsPassword": "..." }
 *     }
 *   }
 * }
 *
 * It never touches library.json and never throws on a missing or broken file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ExtensionStoragePort, PerSoundChoice } from '../contracts.js';
import {
  EXTENSION_ID,
  EXTENSION_VERSION,
  normalizePerSoundChoice,
  normalizePerSoundMap,
} from './settings.js';

type Loose = Record<string, unknown>;

function record(value: unknown): Loose {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Loose) : {};
}

export class FileExtensionStorage implements ExtensionStoragePort {
  readonly dataDir: string;
  readonly file: string;
  private readonly extensionId: string;
  private readonly version: string;
  private readonly listeners = new Set<(all: Record<string, PerSoundChoice>) => void>();

  constructor(options: { dataDir: string; extensionId?: string; version?: string }) {
    this.dataDir = path.resolve(options.dataDir);
    this.extensionId = options.extensionId ?? EXTENSION_ID;
    this.version = options.version ?? EXTENSION_VERSION;
    this.file = path.join(this.dataDir, 'extensions.json');
  }

  private readDocument(): Loose {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as unknown;
      return record(parsed);
    } catch {
      return {};
    }
  }

  private readEntry(): Loose {
    const doc = this.readDocument();
    const extensions = record(doc.extensions);
    return record(extensions[this.extensionId]);
  }

  private writeEntry(entry: Loose): void {
    const doc = this.readDocument();
    const extensions = { ...record(doc.extensions), [this.extensionId]: entry };
    const next = { ...doc, schemaVersion: 1, extensions };
    fs.mkdirSync(this.dataDir, { recursive: true });
    const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
      fs.renameSync(temp, this.file);
    } catch (error) {
      try {
        fs.rmSync(temp, { force: true });
      } catch {
        /* temp may not exist */
      }
      throw error;
    }
  }

  private baseEntry(): Loose {
    const entry = this.readEntry();
    return {
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
      installedVersion: typeof entry.installedVersion === 'string' ? entry.installedVersion : this.version,
      permissions: record(entry.permissions),
      ...entry,
    };
  }

  async getSettings(): Promise<Record<string, unknown> | null> {
    const entry = this.readEntry();
    return entry.settings && typeof entry.settings === 'object' && !Array.isArray(entry.settings)
      ? { ...(entry.settings as Loose) }
      : null;
  }

  async setSettings(settings: Record<string, unknown>): Promise<void> {
    const entry = this.baseEntry();
    entry.settings = { ...record(settings) };
    this.writeEntry(entry);
  }

  async getPerSound(): Promise<Record<string, PerSoundChoice>> {
    const entry = this.readEntry();
    return normalizePerSoundMap(entry.perSound);
  }

  async setPerSound(soundId: string, choice: PerSoundChoice | null): Promise<void> {
    const id = typeof soundId === 'string' ? soundId.trim().slice(0, 200) : '';
    if (!id) return;
    const entry = this.baseEntry();
    const perSound = { ...record(entry.perSound) };
    const clean = choice ? normalizePerSoundChoice(choice) : null;
    if (clean) perSound[id] = clean;
    else delete perSound[id];
    entry.perSound = perSound;
    if (!entry.settings || typeof entry.settings !== 'object' || Array.isArray(entry.settings)) {
      entry.settings = {};
    }
    this.writeEntry(entry);
    const all = normalizePerSoundMap(perSound);
    for (const listener of [...this.listeners]) {
      try {
        listener(all);
      } catch {
        /* a broken listener must not break storage */
      }
    }
  }

  onPerSoundChanged(listener: (all: Record<string, PerSoundChoice>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async getSecret(key: string): Promise<string | null> {
    const secrets = record(this.readEntry().secrets);
    const value = secrets[key];
    return typeof value === 'string' ? value : null;
  }

  async setSecret(key: string, value: string | null): Promise<void> {
    if (typeof key !== 'string' || !key.trim()) return;
    const entry = this.baseEntry();
    const secrets = { ...record(entry.secrets) };
    if (typeof value === 'string' && value) secrets[key] = value;
    else delete secrets[key];
    entry.secrets = secrets;
    this.writeEntry(entry);
  }
}

/** In-memory storage for tests and mock shells. */
export class MemoryExtensionStorage implements ExtensionStoragePort {
  readonly dataDir: string;
  private settings: Record<string, unknown> | null = null;
  private perSound: Record<string, PerSoundChoice> = {};
  private secrets: Record<string, string> = {};
  private readonly listeners = new Set<(all: Record<string, PerSoundChoice>) => void>();

  constructor(options: { dataDir: string; settings?: Record<string, unknown>; perSound?: Record<string, PerSoundChoice> }) {
    this.dataDir = options.dataDir;
    if (options.settings) this.settings = { ...options.settings };
    if (options.perSound) this.perSound = normalizePerSoundMap(options.perSound);
  }

  async getSettings(): Promise<Record<string, unknown> | null> {
    return this.settings ? { ...this.settings } : null;
  }

  async setSettings(settings: Record<string, unknown>): Promise<void> {
    this.settings = { ...record(settings) };
  }

  async getPerSound(): Promise<Record<string, PerSoundChoice>> {
    return normalizePerSoundMap(this.perSound);
  }

  async setPerSound(soundId: string, choice: PerSoundChoice | null): Promise<void> {
    const id = typeof soundId === 'string' ? soundId.trim().slice(0, 200) : '';
    if (!id) return;
    const next = { ...this.perSound };
    const clean = choice ? normalizePerSoundChoice(choice) : null;
    if (clean) next[id] = clean;
    else delete next[id];
    this.perSound = next;
    const all = normalizePerSoundMap(next);
    for (const listener of [...this.listeners]) {
      try {
        listener(all);
      } catch {
        /* ignore */
      }
    }
  }

  onPerSoundChanged(listener: (all: Record<string, PerSoundChoice>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async getSecret(key: string): Promise<string | null> {
    return this.secrets[key] ?? null;
  }

  async setSecret(key: string, value: string | null): Promise<void> {
    if (typeof value === 'string' && value) this.secrets[key] = value;
    else delete this.secrets[key];
  }
}
