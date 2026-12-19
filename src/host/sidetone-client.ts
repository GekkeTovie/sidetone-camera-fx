/**
 * Client for SideTone's local dock bridge, plus a read-only view of SideTone's
 * library and deck.
 *
 * SideTone owns the HID deck and plays the sounds. This client only receives
 * deck cues and sends answers and small requests (play-sound) back. It never
 * writes to SideTone's files.
 */
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import type {
  BridgeMessage,
  SidetoneClientLike,
  SidetoneDeckSummary,
  SidetoneSoundSummary,
} from '../contracts.js';

export type SidetoneClientOptions = {
  /** SideTone's data folder; resolved from the environment when omitted. */
  homeDir?: string;
  log?: (message: string) => void;
  /** Delay between reconnect attempts. Default 1000 ms. */
  reconnectMs?: number;
};

export type SidetoneData = {
  sounds: SidetoneSoundSummary[];
  deck: SidetoneDeckSummary | null;
  libraryLoaded: boolean;
  /** Sound ids that actually sit on a deck page, folder, side key or encoder. */
  usedSoundIds: string[];
};

/** The folder where SideTone keeps library.json, deck.json and deck-bridge.json. */
export function resolveSidetoneDataDir(homeDir?: string): string {
  if (homeDir && homeDir.trim()) return path.resolve(homeDir.trim());
  const env = (process.env.SIDETONE_USER_DATA ?? process.env.SOUNDBOARD_USER_DATA)?.trim();
  if (env) return path.resolve(env);
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Sidetone');
  }
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(configHome, 'Sidetone');
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => (typeof entry === 'string' ? entry.trim() : ''));
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function soundIdOf(value: string): string {
  if (!value) return '';
  if (value.startsWith('folder:') || value.startsWith('nav:')) return '';
  return value;
}

/**
 * Read SideTone's library and deck without ever writing to them. Missing or
 * broken files return empty values, so a fresh install never crashes the app.
 */
export function readSidetoneData(homeDir?: string): SidetoneData {
  const dir = resolveSidetoneDataDir(homeDir);
  const rawLibrary = readJson(path.join(dir, 'library.json'));
  const rawDeck = readJson(path.join(dir, 'deck.json'));

  let sounds: SidetoneSoundSummary[] = [];
  let libraryLoaded = false;
  if (rawLibrary && typeof rawLibrary === 'object') {
    const library = rawLibrary as { sounds?: unknown };
    if (Array.isArray(library.sounds)) {
      libraryLoaded = true;
      sounds = library.sounds
        .map((entry, index) => {
          const sound = (entry ?? {}) as { id?: unknown; name?: unknown; emoji?: unknown; color?: unknown };
          const id = text(sound.id);
          if (!id) return null;
          const summary: SidetoneSoundSummary = {
            id,
            name: text(sound.name, `Sound ${index + 1}`),
          };
          if (typeof sound.emoji === 'string' && sound.emoji.trim()) summary.emoji = sound.emoji.trim();
          if (typeof sound.color === 'string' && sound.color.trim()) summary.color = sound.color.trim();
          return summary;
        })
        .filter((entry): entry is SidetoneSoundSummary => entry !== null);
    }
  }

  let deck: SidetoneDeckSummary | null = null;
  if (rawDeck && typeof rawDeck === 'object') {
    const value = rawDeck as {
      pages?: unknown;
      folders?: unknown;
      page?: unknown;
      side?: unknown;
      encoders?: unknown;
    };
    const pages = Array.isArray(value.pages)
      ? value.pages.map((entry, index) => {
          const page = (entry ?? {}) as { name?: unknown; keys?: unknown };
          return {
            name: text(page.name, `Page ${index + 1}`),
            keys: strings(page.keys),
          };
        })
      : [];
    const folders = Array.isArray(value.folders)
      ? value.folders.map((entry, index) => {
          const folder = (entry ?? {}) as { id?: unknown; name?: unknown; sounds?: unknown };
          return {
            id: text(folder.id, `folder-${index + 1}`),
            name: text(folder.name, `Folder ${index + 1}`),
            sounds: strings(folder.sounds),
          };
        })
      : [];
    const page = Math.max(0, Math.trunc(Number(value.page)) || 0);
    deck = {
      pages,
      folders,
      page: pages.length ? Math.min(page, pages.length - 1) : 0,
      side: strings(value.side),
      encoders: strings(value.encoders),
    };
  }

  const used = new Set<string>();
  if (deck) {
    for (const page of deck.pages) {
      for (const key of page.keys) {
        const id = soundIdOf(key);
        if (id) used.add(id);
      }
    }
    for (const folder of deck.folders) {
      for (const key of folder.sounds) {
        const id = soundIdOf(key);
        if (id) used.add(id);
      }
    }
    for (const key of deck.side) {
      const id = soundIdOf(key);
      if (id) used.add(id);
    }
    for (const key of deck.encoders) {
      const id = soundIdOf(key);
      if (id) used.add(id);
    }
  }

  return { sounds, deck, libraryLoaded, usedSoundIds: [...used] };
}

/**
 * Reconnecting WebSocket client for SideTone's dock bridge. Events:
 * 'connected', 'disconnected', 'welcome', 'deck-cue', 'deck-go', 'deck-cancel',
 * 'panic', 'state'. The message object is passed as the argument.
 */
export class SidetoneClient extends EventEmitter implements SidetoneClientLike {
  private readonly dataDir: string;
  private readonly log: (message: string) => void;
  private readonly reconnectMs: number;
  private ws: WebSocket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private open = false;
  private attempts = 0;

  constructor(options: SidetoneClientOptions = {}) {
    super();
    this.dataDir = resolveSidetoneDataDir(options.homeDir);
    this.log = options.log ?? (() => {});
    this.reconnectMs = Math.max(20, Math.trunc(options.reconnectMs ?? 1000));
  }

  get connected(): boolean {
    return this.open;
  }

  /** SideTone's data folder this client reads from. */
  get homeDir(): string {
    return this.dataDir;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connectNow();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const socket = this.ws;
    this.ws = null;
    const wasOpen = this.open;
    this.open = false;
    if (socket) {
      socket.removeAllListeners();
      try {
        socket.terminate();
      } catch {
        /* already gone */
      }
    }
    if (wasOpen) this.emit('disconnected');
  }

  send(message: BridgeMessage): void {
    const socket = this.ws;
    if (!socket || !this.open || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch (error) {
      this.log(`[sidetone] could not send to bridge: ${(error as Error).message}`);
    }
  }

  private connectNow(): void {
    if (!this.running || this.ws) return;
    const info = readJson(path.join(this.dataDir, 'deck-bridge.json'));
    const port = info && typeof info === 'object' ? Number((info as { port?: unknown }).port) : NaN;
    const token = info && typeof info === 'object' ? (info as { token?: unknown }).token : undefined;
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || typeof token !== 'string' || !token) {
      this.scheduleReconnect();
      return;
    }

    const url = `ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}&role=camera-fx`;
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.on('open', () => {
      if (this.ws !== socket) return;
      this.open = true;
      this.attempts = 0;
      this.log(`[sidetone] connected to dock bridge on 127.0.0.1:${port}`);
      this.emit('connected');
    });

    socket.on('message', (data) => {
      if (this.ws !== socket) return;
      let message: { type?: unknown };
      try {
        const parsed: unknown = JSON.parse(data.toString());
        if (!parsed || typeof parsed !== 'object') return;
        message = parsed as { type?: unknown };
      } catch {
        return;
      }
      switch (message.type) {
        case 'deck-cue':
          this.emit('deck-cue', message);
          break;
        case 'deck-go':
          this.emit('deck-go', message);
          break;
        case 'deck-cancel':
          this.emit('deck-cancel', message);
          break;
        case 'panic':
          this.emit('panic', message);
          break;
        case 'welcome':
          this.emit('welcome', message);
          break;
        default:
          this.emit('state', message);
          break;
      }
    });

    const gone = (): void => {
      if (this.ws !== socket) return;
      this.ws = null;
      const wasOpen = this.open;
      this.open = false;
      try {
        socket.removeAllListeners();
        socket.terminate();
      } catch {
        /* already gone */
      }
      if (wasOpen) {
        this.log('[sidetone] dock bridge disconnected');
        this.emit('disconnected');
      }
      this.scheduleReconnect();
    };

    socket.on('close', gone);
    socket.on('error', () => {
      // 'close' follows and schedules one reconnect.
    });
  }

  private scheduleReconnect(): void {
    if (!this.running || this.timer) return;
    this.attempts += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connectNow();
    }, this.reconnectMs);
    this.timer.unref?.();
  }
}
