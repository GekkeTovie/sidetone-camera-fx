/**
 * Direct virtual camera output for the standalone companion.
 *
 * Starts camera-fx-vcam-writer.exe (our helper that owns the
 * OBSVirtualCamVideo ring) and a hidden Electron page that captures the
 * physical camera, draws the real Camera FX overlay controller on top, and
 * sends RGBA frames to the writer. No OBS Studio process is involved; OBS is
 * only needed for the normal OBS WebSocket scene mode.
 */
import { BrowserWindow, ipcMain, session, type IpcMainEvent } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { vcamWriterPath } from './setup.js';

const MAGIC_CFXW = 0x57465843;
const HEADER_VERSION = 1;

export type DirectVcamOptions = {
  rootDir: string;
  sourceHtmlPath: string;
  preloadPath: string;
  overlayUrl: string;
  width?: number;
  height?: number;
  fps?: number;
  log?: (message: string) => void;
  onStopped?: (error: string | null) => void;
};

export class DirectVirtualCam {
  private readonly options: DirectVcamOptions;
  private writer: ChildProcessWithoutNullStreams | null = null;
  private win: BrowserWindow | null = null;
  private active = false;
  private frames = 0;
  private error: string | null = null;
  private writerBusy = false;
  private waiting: Array<{ resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }> = [];
  private readonly width: number;
  private readonly height: number;
  private readonly fps: number;

  constructor(options: DirectVcamOptions) {
    this.options = options;
    this.width = options.width ?? 1280;
    this.height = options.height ?? 720;
    this.fps = options.fps ?? 15;
  }

  get isActive(): boolean {
    return this.active;
  }

  get frameCount(): number {
    return this.frames;
  }

  get lastError(): string | null {
    return this.error;
  }

  private log(message: string): void {
    try {
      this.options.log?.(message);
    } catch {
      /* a log sink must never break the frame path */
    }
  }

  private readonly onFrame = (event: IpcMainEvent, payload: unknown): void => {
    if (!this.win || event.sender.id !== this.win.webContents.id) return;
    if (!this.writer || !this.writer.stdin.writable || this.writerBusy) return;
    let bytes: Buffer;
    if (payload instanceof ArrayBuffer) bytes = Buffer.from(payload);
    else if (ArrayBuffer.isView(payload)) bytes = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
    else return;
    if (bytes.byteLength !== this.width * this.height * 4) return;
    const ok = this.writer.stdin.write(bytes);
    if (!ok) this.writerBusy = true;
    this.frames += 1;
    this.resolveWaiting();
  };

  private readonly onLog = (event: IpcMainEvent, message: unknown): void => {
    if (!this.win || event.sender.id !== this.win.webContents.id) return;
    this.log(`[vcam] ${String(message)}`);
  };

  private readonly onError = (event: IpcMainEvent, message: unknown): void => {
    if (!this.win || event.sender.id !== this.win.webContents.id) return;
    const text = String(message || 'Camera capture failed.');
    this.error = text;
    this.log(`[vcam] capture error: ${text}`);
    this.rejectWaiting(new Error(text));
  };

  private resolveWaiting(): void {
    const list = this.waiting;
    this.waiting = [];
    for (const entry of list) {
      clearTimeout(entry.timer);
      entry.resolve();
    }
  }

  private rejectWaiting(error: Error): void {
    const list = this.waiting;
    this.waiting = [];
    for (const entry of list) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  private waitForFirstFrame(timeoutMs: number): Promise<void> {
    if (this.frames > 0) return Promise.resolve();
    if (this.error) return Promise.reject(new Error(this.error));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((entry) => entry.timer !== timer);
        reject(new Error('The virtual camera did not receive a camera frame in time. Check the camera and camera permission.'));
      }, timeoutMs);
      this.waiting.push({ resolve, reject, timer });
    });
  }

  async start(): Promise<void> {
    if (this.active) return;
    this.error = null;
    this.frames = 0;
    const writerExe = vcamWriterPath(this.options.rootDir);
    if (!fs.existsSync(writerExe)) {
      throw new Error('The bundled virtual camera frame writer (virtualcam\\bin\\camera-fx-vcam-writer.exe) is missing. Build it with scripts\\build-virtualcam.ps1 or use the release zip.');
    }
    if (!fs.existsSync(this.options.sourceHtmlPath)) {
      throw new Error('The virtual camera capture page is missing from the app folder.');
    }
    if (!this.options.overlayUrl) {
      throw new Error('The overlay server is not ready yet.');
    }

    const writer = spawn(writerExe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.writer = writer;
    writer.stdin.on('drain', () => {
      this.writerBusy = false;
    });
    let stderr = '';
    writer.stderr.setEncoding('utf8');
    writer.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });

    let stdoutBuffer = '';
    let readyResolve: (() => void) | null = null;
    let readyReject: ((error: Error) => void) | null = null;
    const ready = new Promise<void>((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    writer.stdout.setEncoding('utf8');
    writer.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('READY')) readyResolve?.();
        else if (line.startsWith('STOPPING')) this.log(`[vcam] writer stopped (${line.trim()})`);
      }
    });
    writer.on('error', (error) => {
      readyReject?.(error);
      this.error = error.message;
    });
    writer.on('exit', (code, signal) => {
      if (this.writer === writer) {
        this.writer = null;
      }
      const detail = stderr.trim() || `Frame writer exited (${code ?? signal ?? 'unknown'}).`;
      if (this.frames === 0) readyReject?.(new Error(detail));
      if (this.active) {
        this.error = detail;
        this.log(`[vcam] writer exited: ${detail}`);
        void this.stopInternal(false);
        try {
          this.options.onStopped?.(detail);
        } catch {
          /* status callbacks must never break cleanup */
        }
      }
    });

    const header = Buffer.alloc(24);
    header.writeUInt32LE(MAGIC_CFXW, 0);
    header.writeUInt32LE(HEADER_VERSION, 4);
    header.writeUInt32LE(this.width, 8);
    header.writeUInt32LE(this.height, 12);
    header.writeUInt32LE(this.fps, 16);
    header.writeUInt32LE(0, 20); // RGBA
    writer.stdin.write(header);

    let readyTimer: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        ready,
        new Promise<never>((_resolve, reject) => {
          readyTimer = setTimeout(() => {
            reject(new Error(stderr.trim() || 'The virtual camera writer did not become ready in time.'));
          }, 6000);
        }),
      ]);
    } catch (error) {
      if (readyTimer) clearTimeout(readyTimer);
      await this.stopInternal(false);
      throw error instanceof Error ? error : new Error(String(error));
    }
    if (readyTimer) clearTimeout(readyTimer);

    this.active = true;
    ipcMain.on('vcam:frame', this.onFrame);
    ipcMain.on('vcam:log', this.onLog);
    ipcMain.on('vcam:error', this.onError);

    try {
      const captureSession = session.fromPartition('vcam-capture');
      captureSession.setPermissionRequestHandler((_contents, permission, callback) => {
        callback(permission === 'media');
      });
      captureSession.setPermissionCheckHandler((_contents, permission) => permission === 'media');

      const win = new BrowserWindow({
        width: this.width,
        height: this.height,
        show: false,
        title: 'SideTone Camera FX virtual camera source',
        webPreferences: {
          preload: this.options.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
          session: captureSession,
          backgroundThrottling: false,
          webSecurity: false,
        },
      });
      this.win = win;
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.on('closed', () => {
        if (this.win === win) this.win = null;
      });
      const url =
        pathToFileURL(this.options.sourceHtmlPath).toString() +
        `?width=${this.width}&height=${this.height}&fps=${this.fps}&overlay=${encodeURIComponent(this.options.overlayUrl)}`;
      await win.loadURL(url);
      await this.waitForFirstFrame(12000);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.stopInternal(false);
      throw new Error(`Virtual camera capture could not start: ${message}`);
    }
  }

  async stop(): Promise<void> {
    await this.stopInternal(true);
  }

  private async stopInternal(graceful: boolean): Promise<void> {
    this.active = false;
    this.rejectWaiting(new Error('Virtual camera stopped.'));
    ipcMain.removeListener('vcam:frame', this.onFrame);
    ipcMain.removeListener('vcam:log', this.onLog);
    ipcMain.removeListener('vcam:error', this.onError);
    const win = this.win;
    this.win = null;
    if (win && !win.isDestroyed()) {
      try {
        win.destroy();
      } catch {
        /* already closed */
      }
    }
    const writer = this.writer;
    this.writer = null;
    this.writerBusy = false;
    if (writer) {
      try {
        writer.stdin.end();
      } catch {
        /* already closed */
      }
      if (!graceful) {
        try {
          writer.kill();
        } catch {
          /* already gone */
        }
      } else if (writer.exitCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            try {
              writer.kill();
            } catch {
              /* already gone */
            }
            resolve();
          }, 1200);
          timer.unref?.();
          writer.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
  }
}
