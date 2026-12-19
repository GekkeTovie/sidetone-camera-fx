/**
 * Thin adapter between the SideTone extension shell context and our own
 * runtime port. Dolfijn can wire the shell to `SidetoneShellContext`; nothing
 * in the engine or runtime knows about SideTone internals.
 */
import type {
  ExtensionLogEntry,
  ExtensionPermission,
  ExtensionStatusReport,
  SidetoneShellContext,
  SoundPlayEvent,
} from '../contracts.js';

export type ShellAdapter = {
  extensionId: string;
  version: string;
  packageRoot: string;
  dataDir: string;
  onSoundPlay(handler: (event: SoundPlayEvent) => void): () => void;
  permissions(): Promise<Record<ExtensionPermission, boolean>>;
  storage: SidetoneShellContext['storage'];
  reportStatus(status: ExtensionStatusReport): void;
  log(entry: ExtensionLogEntry): void;
  onDisable(handler: () => void): () => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validates and wraps a SidetoneShellContext. Missing permissions are treated
 * as denied: an extension never gets OBS or a local port silently.
 */
export function adaptShellContext(context: SidetoneShellContext): ShellAdapter {
  if (!isRecord(context)) throw new Error('SidetoneShellContext must be an object.');
  const extension = context.extension;
  if (!isRecord(extension) || typeof extension.id !== 'string' || !extension.id) {
    throw new Error('SidetoneShellContext.extension.id is required.');
  }
  if (typeof extension.dir !== 'string' || !extension.dir) {
    throw new Error('SidetoneShellContext.extension.dir is required.');
  }
  const events = context.events;
  if (!isRecord(events) || typeof events.on !== 'function') {
    throw new Error('SidetoneShellContext.events.on(event, handler) is required.');
  }
  const storage = context.storage;
  if (
    !isRecord(storage) ||
    typeof storage.getSettings !== 'function' ||
    typeof storage.setSettings !== 'function' ||
    typeof storage.getPerSound !== 'function' ||
    typeof storage.setPerSound !== 'function'
  ) {
    throw new Error('SidetoneShellContext.storage must provide getSettings/setSettings/getPerSound/setPerSound.');
  }
  if (storage.dataDir !== undefined && typeof storage.dataDir !== 'string') {
    throw new Error('SidetoneShellContext.storage.dataDir must be a string.');
  }
  const dataDir =
    typeof extension.dataDir === 'string' && extension.dataDir
      ? extension.dataDir
      : typeof storage.dataDir === 'string' && storage.dataDir
        ? storage.dataDir
        : typeof context.shell?.userDataDir === 'string' && context.shell.userDataDir
          ? `${context.shell.userDataDir}/extensions-data/${extension.id}`
          : '';
  if (!dataDir) {
    throw new Error('No data folder: set extension.dataDir, storage.dataDir or shell.userDataDir.');
  }
  const permissionsPort = context.permissions;
  const onSoundPlay = (handler: (event: SoundPlayEvent) => void): (() => void) => {
    const unsubscribe = context.events.on('sound.play', (event) => {
      if (!isRecord(event) || event.type !== 'sound.play') return;
      handler(event as unknown as SoundPlayEvent);
    });
    return typeof unsubscribe === 'function' ? unsubscribe : () => {};
  };
  return {
    extensionId: extension.id,
    version: typeof extension.version === 'string' ? extension.version : '0.0.0',
    packageRoot: extension.dir,
    dataDir,
    storage,
    onSoundPlay,
    async permissions(): Promise<Record<ExtensionPermission, boolean>> {
      const read = async (name: ExtensionPermission): Promise<boolean> => {
        if (!permissionsPort || typeof permissionsPort.has !== 'function') return false;
        try {
          return (await permissionsPort.has(name)) === true;
        } catch {
          return false;
        }
      };
      const [obs, overlay] = await Promise.all([read('obs'), read('local-overlay')]);
      return { obs, 'local-overlay': overlay };
    },
    reportStatus(status: ExtensionStatusReport): void {
      try {
        if (typeof context.reportStatus === 'function') context.reportStatus(status);
      } catch {
        /* a shell status error must not stop the engine */
      }
    },
    log(entry: ExtensionLogEntry): void {
      try {
        if (typeof context.log === 'function') context.log(entry);
      } catch {
        /* ignore */
      }
    },
    onDisable(handler: () => void): () => void {
      const lifecycle = context.lifecycle;
      if (!lifecycle || typeof lifecycle.onDisable !== 'function') return () => {};
      const unsubscribe = lifecycle.onDisable(handler);
      return typeof unsubscribe === 'function' ? unsubscribe : () => {};
    },
  };
}
