/**
 * CameraHost: the standalone companion shell around CameraEngine.
 *
 * The shared engine (src/engine/camera-engine.ts) owns the overlay server, the
 * OBS connection and the camera actions. This shell adds the pieces that only
 * the standalone companion has: the SideTone dock-bridge client, the sound and
 * deck list for the UI, test sounds and camera-effects.json storage.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CameraEngine } from '../engine/camera-engine.js';
import type {
  BridgeDeckCancel,
  BridgeDeckCue,
  BridgeDeckGo,
  HostOptions,
  HostSnapshot,
  SidetoneClientLike,
  SidetoneDeckSummary,
  SidetoneSoundSummary,
} from '../contracts.js';

function sidetoneDataDir(): string {
  const override = (process.env.SIDETONE_USER_DATA ?? process.env.SOUNDBOARD_USER_DATA)?.trim();
  if (override) return path.resolve(override);
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Roaming'), 'Sidetone');
  }
  return path.join(process.env.HOME ?? '.', '.config', 'Sidetone');
}

/** Minimal tolerant reader used only when sidetone-client.ts is not present. */
function readSidetoneFallback(): {
  sounds: SidetoneSoundSummary[];
  deck: SidetoneDeckSummary | null;
  libraryLoaded: boolean;
} {
  const dir = sidetoneDataDir();
  let sounds: SidetoneSoundSummary[] = [];
  let libraryLoaded = false;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8')) as {
      sounds?: unknown;
    };
    if (Array.isArray(raw.sounds)) {
      libraryLoaded = true;
      sounds = raw.sounds
        .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
        .filter((entry) => typeof entry.id === 'string' && typeof entry.name === 'string')
        .map((entry) => ({
          id: String(entry.id),
          name: String(entry.name),
          emoji: typeof entry.emoji === 'string' ? entry.emoji : undefined,
          color: typeof entry.color === 'string' ? entry.color : undefined,
        }));
    }
  } catch {
    /* SideTone may not have written a library yet */
  }
  let deck: SidetoneDeckSummary | null = null;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'deck.json'), 'utf8')) as Record<string, unknown>;
    const pages = Array.isArray(raw.pages)
      ? raw.pages
          .filter((page): page is Record<string, unknown> => Boolean(page) && typeof page === 'object')
          .map((page) => ({
            name: typeof page.name === 'string' ? page.name : 'Page',
            keys: Array.isArray(page.keys) ? page.keys.map((key) => (typeof key === 'string' ? key : '')) : [],
          }))
      : [];
    const folders = Array.isArray(raw.folders)
      ? raw.folders
          .filter((folder): folder is Record<string, unknown> => Boolean(folder) && typeof folder === 'object')
          .map((folder) => ({
            id: typeof folder.id === 'string' ? folder.id : '',
            name: typeof folder.name === 'string' ? folder.name : 'Folder',
            sounds: Array.isArray(folder.sounds)
              ? folder.sounds.map((key) => (typeof key === 'string' ? key : ''))
              : [],
          }))
      : [];
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry : '')) : [];
    deck = {
      pages,
      folders,
      page: typeof raw.page === 'number' && Number.isFinite(raw.page) ? Math.max(0, Math.trunc(raw.page)) : 0,
      side: strings(raw.side),
      encoders: strings(raw.encoders),
    };
  } catch {
    /* no deck yet: sound-only setup still works */
  }
  return { sounds, deck, libraryLoaded };
}

export class CameraHost extends CameraEngine {
  private readonly sidetone: SidetoneClientLike;
  private sounds: SidetoneSoundSummary[] = [];
  private deck: SidetoneDeckSummary | null = null;
  private libraryLoaded = false;

  constructor(options: HostOptions) {
    const sidetone: SidetoneClientLike =
      options.sidetone ??
      (() => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const mod = require('./sidetone-client.js') as {
          SidetoneClient: new (opts?: { log?: (m: string) => void }) => SidetoneClientLike;
        };
        return new mod.SidetoneClient({ log: options.log });
      })();

    super({
      homeDir: options.homeDir,
      overlayDir: options.overlayDir,
      ...(options.log ? { log: options.log } : {}),
      ...(options.obs ? { obs: options.obs } : {}),
      ...(options.port !== undefined ? { port: options.port } : {}),
      ...(options.autoConnect !== undefined ? { autoConnect: options.autoConnect } : {}),
      configSource: 'file',
      bridgeSend: (message) => {
        try {
          sidetone.send(message as never);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          if (options.log) options.log(`[bridge] send failed: ${text}`);
        }
      },
    });
    this.sidetone = sidetone;
    this.attachSidetoneEvents();
  }

  private sidetoneConnected(): boolean {
    return Boolean(this.sidetone && this.sidetone.connected);
  }

  override async start(): Promise<{ port: number; token: string; overlayUrl: string }> {
    const started = await super.start();
    try {
      this.sidetone.start();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.log(`[bridge] could not start the SideTone client: ${text}`);
    }
    void this.refreshSidetone();
    return started;
  }

  override async stop(): Promise<void> {
    try {
      this.sidetone.stop();
    } catch {
      /* injected fake may not be started */
    }
    await super.stop();
  }

  override snapshot(): HostSnapshot {
    const snap = super.snapshot();
    snap.bridge = {
      status: this.sidetoneConnected() ? 'connected' : 'disconnected',
      message: this.sidetoneConnected()
        ? 'SideTone dock bridge is connected.'
        : 'SideTone is not connected. Start SideTone with the dock bridge.',
    };
    snap.sounds = this.sounds.map((sound) => ({ ...sound }));
    snap.deck = this.deck ? structuredClone(this.deck) : null;
    snap.libraryLoaded = this.libraryLoaded;
    return snap;
  }

  private attachSidetoneEvents(): void {
    if (!this.sidetone || typeof this.sidetone.on !== 'function') return;
    this.sidetone.on('deck-cue', (cue: BridgeDeckCue) => {
      void this.handleBridgeCue(cue);
    });
    this.sidetone.on('deck-go', (go: BridgeDeckGo) => {
      this.handleBridgeGo(go);
    });
    this.sidetone.on('deck-cancel', (cancel: BridgeDeckCancel) => {
      this.handleBridgeCancel(cancel);
    });
    this.sidetone.on('panic', () => {
      void this.panic();
    });
    this.sidetone.on('connected', () => {
      void this.refreshSidetone();
      this.emitSnapshot();
    });
    this.sidetone.on('disconnected', () => {
      this.emitSnapshot();
    });
  }

  async refreshSidetone(): Promise<void> {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require('./sidetone-client.js') as {
        readSidetoneData?: () => {
          sounds?: SidetoneSoundSummary[];
          deck?: SidetoneDeckSummary | null;
          libraryLoaded?: boolean;
        };
      };
      const data = typeof mod.readSidetoneData === 'function' ? mod.readSidetoneData() : readSidetoneFallback();
      this.sounds = Array.isArray(data.sounds) ? data.sounds : [];
      this.deck = data.deck ?? null;
      this.libraryLoaded = data.libraryLoaded === true;
    } catch {
      const data = readSidetoneFallback();
      this.sounds = data.sounds;
      this.deck = data.deck;
      this.libraryLoaded = data.libraryLoaded;
    }
    this.emitSnapshot();
  }

  async testSound(soundId: string): Promise<void> {
    if (!this.sidetoneConnected()) throw new Error('Start SideTone to play a sound through its audio engine.');
    if (!soundId) throw new Error('Pick a sound first.');
    try {
      this.sidetone.send({ type: 'play-sound', soundId });
    } catch (error) {
      this.log(`[bridge] send failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
