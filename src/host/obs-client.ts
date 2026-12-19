/**
 * Minimal OBS WebSocket 5.x client: handshake, authentication, requests and events.
 * No OBS operations live here; the manager owns the safe request set.
 */
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import WebSocket, { type RawData } from 'ws';
import type { ObsClientLike } from '../contracts.js';

export type ObsClientOptions = {
  /** Timeout for one request, in milliseconds. Default 5000. */
  requestTimeoutMs?: number;
  /** Timeout for the connect handshake, in milliseconds. Default 5000. */
  connectTimeoutMs?: number;
};

type PendingRequest = {
  requestType: string;
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export type ObsAuthError = Error & { code?: number };

/**
 * OBS WebSocket authentication string:
 * base64(sha256(base64(sha256(password + salt)) + challenge)).
 */
export function obsAuth(password: string, salt: string, challenge: string): string {
  const secret = createHash('sha256').update(password + salt).digest('base64');
  return createHash('sha256').update(secret + challenge).digest('base64');
}

function messageText(raw: RawData): string {
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
  return Buffer.from(raw as ArrayBuffer).toString('utf8');
}

export class ObsClient extends EventEmitter implements ObsClientLike {
  private socket: WebSocket | null = null;
  private identified = false;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private readonly connectTimeoutMs: number;

  constructor(options: ObsClientOptions = {}) {
    super();
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 5000;
  }

  get connected(): boolean {
    return this.identified && Boolean(this.socket) && this.socket?.readyState === WebSocket.OPEN;
  }

  connect(url: string, password = ''): Promise<void> {
    if (this.socket) this.disconnect();
    this.identified = false;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const socket = new WebSocket(url, { handshakeTimeout: this.connectTimeoutMs });
      this.socket = socket;

      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };

      timer = setTimeout(() => {
        finish(new Error('Timed out connecting to OBS'));
        try {
          socket.terminate();
        } catch {
          /* already gone */
        }
      }, this.connectTimeoutMs);

      socket.on('message', (raw: RawData) => {
        if (this.socket !== socket) return;
        let message: { op?: number; d?: Record<string, unknown> };
        try {
          message = JSON.parse(messageText(raw)) as { op?: number; d?: Record<string, unknown> };
        } catch {
          return;
        }
        const data = message.d ?? {};
        if (message.op === 0) {
          const hello = data as {
            rpcVersion?: number;
            authentication?: { challenge?: string; salt?: string };
          };
          const identify: Record<string, unknown> = {
            rpcVersion: typeof hello.rpcVersion === 'number' ? hello.rpcVersion : 1,
          };
          if (hello.authentication) {
            identify.authentication = obsAuth(
              password ?? '',
              String(hello.authentication.salt ?? ''),
              String(hello.authentication.challenge ?? ''),
            );
          }
          try {
            socket.send(JSON.stringify({ op: 1, d: identify }));
          } catch (error) {
            finish(error instanceof Error ? error : new Error(String(error)));
          }
          return;
        }
        if (message.op === 2) {
          this.identified = true;
          finish();
          this.emit('connected');
          return;
        }
        if (message.op === 5) {
          this.emit('event', data.eventType, data.eventIntent, data.eventData);
          return;
        }
        if (message.op === 7) {
          this.handleResponse(data);
        }
      });

      socket.on('error', (error: Error) => {
        if (this.socket !== socket) return;
        finish(error instanceof Error ? error : new Error(String(error)));
      });

      socket.on('close', (code: number, reasonBuffer: Buffer) => {
        if (this.socket !== socket) return;
        const wasIdentified = this.identified;
        this.identified = false;
        this.socket = null;
        const reason = Buffer.isBuffer(reasonBuffer) ? reasonBuffer.toString('utf8') : '';
        const error = new Error(`OBS connection closed (${code}${reason ? `: ${reason}` : ''})`);
        finish(error);
        this.rejectPending(error);
        if (wasIdentified) this.emit('disconnected', code, reason);
      });
    });
  }

  request<T = Record<string, unknown>>(
    requestType: string,
    requestData?: Record<string, unknown>,
  ): Promise<T> {
    if (!this.connected || !this.socket) {
      return Promise.reject(new Error('OBS is not connected'));
    }
    const requestId = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(requestId)) return;
        reject(new Error(`OBS request ${requestType} timed out`));
      }, this.requestTimeoutMs);
      this.pending.set(requestId, {
        requestType,
        resolve: resolve as (value: Record<string, unknown>) => void,
        reject,
        timer,
      });
      try {
        this.socket?.send(
          JSON.stringify({
            op: 6,
            d: {
              requestType,
              requestId,
              ...(requestData === undefined ? {} : { requestData }),
            },
          }),
        );
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  disconnect(): void {
    const socket = this.socket;
    if (!socket) return;
    try {
      if (socket.readyState === WebSocket.OPEN) socket.close(1000, 'disconnect');
      else if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
    } catch {
      try {
        socket.terminate();
      } catch {
        /* already gone */
      }
    }
  }

  private handleResponse(data: Record<string, unknown>): void {
    const requestId = String(data.requestId ?? '');
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    const status = (data.requestStatus ?? {}) as {
      result?: boolean;
      code?: number;
      comment?: string;
    };
    if (status.result === true) {
      pending.resolve((data.responseData ?? {}) as Record<string, unknown>);
      return;
    }
    const error: ObsAuthError = new Error(
      status.comment || `OBS request ${pending.requestType} failed (${status.code ?? 'unknown'})`,
    );
    if (typeof status.code === 'number') error.code = status.code;
    pending.reject(error);
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
