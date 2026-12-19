/**
 * Cue gate: one camera action at a time, with cooldowns and the clean-plate fallback.
 *
 * This class is pure: it knows nothing about OBS, the overlay socket or Electron.
 * The host asks canPlay(), calls start() when it accepts, and finish() when the
 * overlay reports done or its local safety timer fires.
 */
import type {
  ActionId,
  ActionSpec,
  CameraFxConfig,
  CueBlockReason,
  CueDecision,
  RunningAction,
} from '../contracts.js';
import { actionById, actionEnabled, ACTIONS } from './actions.js';
import {
  MAX_HIDE_SECONDS,
  MIN_HIDE_SECONDS,
  normalizeConfig,
} from './config.js';

/** How long Instant Transmission holds its gesture, hide and pop-back phases. */
const INSTANT_GESTURE_MS = 1200;
const INSTANT_RETURN_MS = 800;

export type DurationOverride = {
  /** Instant Transmission: run-specific hide seconds (2..8). */
  hideSeconds?: number;
  /** Run-specific duration in ms (clamped to 100..cap). */
  durationMs?: number;
};

export type CanPlayOptions = {
  hasCleanPlate: boolean;
  hasObs: boolean;
  hasOverlay: boolean;
  now?: number;
  hideSeconds?: number;
  durationMs?: number;
};

export type StartOptions = {
  fallback?: boolean;
  hasCleanPlate?: boolean;
  now?: number;
  durationMs?: number;
  hideSeconds?: number;
};

export type CueGateOptions = {
  now?: () => number;
};

/** The hide time for Instant Transmission, clamped to 2..8 seconds. */
export function hideSecondsFor(config: CameraFxConfig, action: ActionSpec, override?: number): number {
  if (action.id !== 'instant-transmission') return 0;
  const raw = override !== undefined ? override : config.actionSettings[action.id]?.hideSeconds;
  const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : MAX_HIDE_SECONDS;
  return Math.min(MAX_HIDE_SECONDS, Math.max(MIN_HIDE_SECONDS, value));
}

/**
 * The wall-clock duration of an action after the global cap. The config is
 * normalized to <= 15000 ms, so the hard cap applies even to a hand-built object.
 * A per-run override (per-sound settings) is clamped the same way.
 */
export function actionDurationMs(
  config: CameraFxConfig,
  action: ActionSpec,
  override: DurationOverride = {},
): number {
  const cap = Math.min(15000, Math.max(1000, config.maxDurationMs));
  const wanted =
    typeof override.durationMs === 'number' && Number.isFinite(override.durationMs)
      ? Math.max(100, Math.round(override.durationMs))
      : action.id === 'instant-transmission'
        ? INSTANT_GESTURE_MS + hideSecondsFor(config, action, override.hideSeconds) * 1000 + INSTANT_RETURN_MS
        : action.durationMs;
  return Math.max(1, Math.min(cap, wanted));
}

function cooldownFor(config: CameraFxConfig, action: ActionSpec): number {
  if (action.id === 'flashbang') {
    // The config is clamped to >= 1200, but keep the floor here too for hand-built configs.
    return Math.max(1200, action.cooldownMs, config.flash.cooldownMs);
  }
  return Math.max(0, action.cooldownMs);
}

export class CueGate {
  private config: CameraFxConfig;
  private running: RunningAction | null = null;
  private generation = 0;
  private lastStart = new Map<ActionId, number>();
  private readonly clock: () => number;

  constructor(config: CameraFxConfig, options: CueGateOptions = {}) {
    this.config = normalizeConfig(config);
    this.clock = options.now ?? (() => Date.now());
  }

  configure(config: CameraFxConfig): void {
    this.config = normalizeConfig(config);
  }

  private now(value?: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : this.clock();
  }

  /** Drops an action whose end time has passed, even if its done signal never came. */
  private expire(now: number): void {
    if (this.running && now >= this.running.endsAt) this.running = null;
  }

  private deny(reason: CueBlockReason, message: string, action?: ActionSpec): CueDecision {
    return action ? { allowed: false, reason, message, action } : { allowed: false, reason, message };
  }

  canPlay(actionId: string, options: CanPlayOptions): CueDecision {
    const action = actionById(actionId);
    if (!action) return this.deny('unknown', `Unknown camera action: ${String(actionId)}`);

    const now = this.now(options.now);
    this.expire(now);

    if (!actionEnabled(this.config, action)) {
      return this.deny(
        'disabled',
        action.optIn
          ? `"${action.name}" is opt-in and switched off. Enable it first.`
          : `"${action.name}" is switched off.`,
        action,
      );
    }

    if (!options.hasObs || !options.hasOverlay) {
      return this.deny(
        'unavailable',
        !options.hasObs
          ? 'OBS is not connected. The effect cannot play.'
          : 'The overlay page is not ready. The effect cannot play.',
        action,
      );
    }

    const last = this.lastStart.get(action.id);
    const cooldown = cooldownFor(this.config, action);
    if (last !== undefined && now - last < cooldown) {
      const left = Math.ceil(cooldown - (now - last));
      return this.deny('cooldown', `"${action.name}" is cooling down for ${left} ms.`, action);
    }

    if (this.running) {
      const activeSpec = actionById(this.running.actionId);
      if (!activeSpec || activeSpec.busyPolicy !== 'restart') {
        return this.deny('busy', `"${this.running.name}" is still running.`, action);
      }
      // A short active action may be restarted; the host clears it before start().
    }

    const fallback = action.needsCleanPlate && !options.hasCleanPlate;
    const durationMs = actionDurationMs(this.config, action, {
      ...(options.hideSeconds !== undefined ? { hideSeconds: options.hideSeconds } : {}),
      ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
    });
    return { allowed: true, action, fallback, durationMs };
  }

  /** Commits a new action. Call only after canPlay() allowed it. */
  start(actionId: ActionId, options: StartOptions = {}): RunningAction {
    const action = actionById(actionId);
    if (!action) throw new Error(`Unknown camera action: ${String(actionId)}`);
    const now = this.now(options.now);
    this.generation += 1;
    const fallback =
      typeof options.fallback === 'boolean'
        ? options.fallback
        : action.needsCleanPlate && options.hasCleanPlate === false;
    const cap = Math.min(15000, Math.max(1000, this.config.maxDurationMs));
    const durationMs =
      typeof options.durationMs === 'number' && Number.isFinite(options.durationMs)
        ? Math.min(cap, Math.max(1, Math.round(options.durationMs)))
        : actionDurationMs(this.config, action, {
            ...(options.hideSeconds !== undefined ? { hideSeconds: options.hideSeconds } : {}),
          });
    const running: RunningAction = {
      actionId: action.id,
      name: action.name,
      generation: this.generation,
      startedAt: now,
      endsAt: now + durationMs,
      fallback,
    };
    this.running = running;
    this.lastStart.set(action.id, now);
    return { ...running };
  }

  /**
   * Ends the current action. With an actionId or generation the call is ignored
   * when it belongs to an older action, so a stale timer can never clear a new one.
   */
  finish(actionId?: ActionId, generation?: number): void {
    if (!this.running) return;
    if (actionId !== undefined && this.running.actionId !== actionId) return;
    if (generation !== undefined && this.running.generation !== generation) return;
    this.running = null;
  }

  /** Emergency stop: clears the active action at once. Cooldowns stay in place. */
  panic(): void {
    this.running = null;
  }

  active(now?: number): RunningAction | null {
    const time = this.now(now);
    this.expire(time);
    return this.running ? { ...this.running } : null;
  }

  remainingMs(now?: number): number {
    const time = this.now(now);
    this.expire(time);
    if (!this.running) return 0;
    return Math.max(0, this.running.endsAt - time);
  }

  /** Read-only list for tests and diagnostics. */
  actionIds(): ActionId[] {
    return ACTIONS.map((action) => action.id);
  }
}
