/**
 * In-memory SideTone shell mock for tests and local dry runs. It implements the
 * same SidetoneShellContext contract Dolfijn's shell will provide.
 */
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  ExtensionLogEntry,
  ExtensionPermission,
  ExtensionStatusReport,
  SidetoneShellContext,
  SoundPlayEvent,
} from '../contracts.js';
import { MemoryExtensionStorage } from './storage.js';
import { EXTENSION_ID, EXTENSION_VERSION, normalizePerSoundMap } from './settings.js';
import type { PerSoundChoice } from '../contracts.js';

export type MockShellOptions = {
  dir?: string;
  dataDir?: string;
  permissions?: Partial<Record<ExtensionPermission, boolean>>;
  settings?: Record<string, unknown>;
  perSound?: Record<string, PerSoundChoice>;
  secrets?: Record<string, string>;
};

export type MockShell = {
  context: SidetoneShellContext;
  storage: MemoryExtensionStorage;
  statuses: ExtensionStatusReport[];
  logs: ExtensionLogEntry[];
  emitSoundPlay(event: Partial<SoundPlayEvent> & { soundId: string }): void;
  setPermission(name: ExtensionPermission, granted: boolean): void;
  disable(): void;
};

export async function createMockShell(options: MockShellOptions = {}): Promise<MockShell> {
  const dataDir = options.dataDir ?? (await fsp.mkdtemp(path.join(os.tmpdir(), 'camera-fx-shell-')));
  const storage = new MemoryExtensionStorage({
    dataDir,
    settings: options.settings,
    perSound: normalizePerSoundMap(options.perSound ?? {}),
  });
  for (const [key, value] of Object.entries(options.secrets ?? {})) {
    await storage.setSecret(key, value);
  }
  const handlers = new Set<(event: SoundPlayEvent) => void>();
  const disableHandlers = new Set<() => void>();
  const permissions: Record<ExtensionPermission, boolean> = {
    obs: options.permissions?.obs !== false,
    'local-overlay': options.permissions?.['local-overlay'] !== false,
  };
  const statuses: ExtensionStatusReport[] = [];
  const logs: ExtensionLogEntry[] = [];

  const context: SidetoneShellContext = {
    extension: {
      id: EXTENSION_ID,
      version: EXTENSION_VERSION,
      dir: options.dir ?? process.cwd(),
      dataDir,
    },
    shell: { version: 'mock-shell', platform: process.platform, userDataDir: dataDir },
    events: {
      on(_event, handler) {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
    },
    storage,
    permissions: {
      has(name) {
        return permissions[name] === true;
      },
    },
    reportStatus(status) {
      statuses.push(status);
    },
    log(entry) {
      logs.push(entry);
    },
    lifecycle: {
      onDisable(handler) {
        disableHandlers.add(handler);
        return () => disableHandlers.delete(handler);
      },
    },
  };

  return {
    context,
    storage,
    statuses,
    logs,
    emitSoundPlay(event) {
      // Exact confirmed payload shape: every field is present.
      const payload: SoundPlayEvent = {
        type: 'sound.play',
        soundId: event.soundId,
        name: event.name ?? event.soundId,
        tags: Array.isArray(event.tags) ? event.tags : [],
        volume: typeof event.volume === 'number' && Number.isFinite(event.volume) ? event.volume : 1,
        source: event.source ?? 'deck',
        timestamp: typeof event.timestamp === 'number' && Number.isFinite(event.timestamp) ? event.timestamp : Date.now(),
      };
      for (const handler of [...handlers]) handler(payload);
    },
    setPermission(name, granted) {
      permissions[name] = granted;
    },
    disable() {
      for (const handler of [...disableHandlers]) handler();
    },
  };
}
