/**
 * Adapter for the real Sidetone extension host API on the
 * `extensions-infrastructure` branch (commit 96edbae):
 *
 *   export async function onEnable(context)
 *     // context = { id, version, directory, dataDirectory, settings, permissions, log }
 *     // may return { status: 'needs_setup' }
 *   export async function onDisable()
 *   export function onSignal(signal, { choice, test, dataDirectory, permissions, log })
 *
 * A throw of an Error with a known `code` (and optional boolean `recoverable`)
 * keeps that code in the host. The host owns `off | ready | needs_setup | error`.
 * This file wraps the shared CameraFxExtensionRuntime with an in-memory shell
 * adapter; settings, per-sound choices, the data folder, permissions and the
 * log channel all come from the host context.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  ActionId,
  ExtensionLogEntry,
  ExtensionPermission,
  ExtensionStatusReport,
  PlayResult,
  SidetoneShellContext,
  SoundPlayEvent,
} from '../contracts.js';
import { CameraFxExtensionRuntime } from './runtime.js';
import type { ShellAdapter } from './shell-adapter.js';
import {
  EXTENSION_ID,
  EXTENSION_VERSION,
  normalizeContractChoice,
  normalizeExtensionSettings,
} from './settings.js';

export type SidetonePermissionContext = {
  list?: readonly string[];
  has?: (name: string) => boolean;
};

export type SidetoneEnableContext = {
  id?: string;
  version?: string;
  directory?: string;
  dataDirectory?: string;
  settings?: Record<string, unknown>;
  permissions?: SidetonePermissionContext;
  log?: (message: unknown) => void;
};

export type SidetoneSignalContext = {
  choice?: Record<string, unknown> | null;
  test?: boolean;
  dataDirectory?: string;
  permissions?: SidetonePermissionContext;
  log?: (message: unknown) => void;
};

export type SidetoneContractErrorCode =
  | 'OBS_NOT_CONNECTED'
  | 'OBS_AUTH_FAILED'
  | 'OVERLAY_PORT_IN_USE'
  | 'INVALID_CONFIG'
  | 'ASSET_MISSING';

const KNOWN_CODES: SidetoneContractErrorCode[] = [
  'OBS_NOT_CONNECTED',
  'OBS_AUTH_FAILED',
  'OVERLAY_PORT_IN_USE',
  'INVALID_CONFIG',
  'ASSET_MISSING',
];

/** Error with one of the agreed extension error codes. The host reads `code` and `recoverable`. */
export class CameraFxContractError extends Error {
  readonly code: SidetoneContractErrorCode;
  readonly recoverable: boolean;

  constructor(code: SidetoneContractErrorCode, message: string, recoverable = true) {
    const clean = String(message || code).replace(/\s+/g, ' ').trim();
    super(clean || code);
    this.name = 'CameraFxContractError';
    this.code = code;
    this.recoverable = recoverable;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function knownCode(value: unknown): SidetoneContractErrorCode | null {
  return typeof value === 'string' && (KNOWN_CODES as string[]).includes(value)
    ? (value as SidetoneContractErrorCode)
    : null;
}

function playFailureCode(runtime: CameraFxExtensionRuntime, result: PlayResult): SidetoneContractErrorCode {
  const code = knownCode(runtime.getStatus().code);
  if (code) return code;
  if (result.reason === 'unavailable') return 'OBS_NOT_CONNECTED';
  return 'INVALID_CONFIG';
}

type LogSink = (message: unknown) => void;

type Controller = {
  runtime: CameraFxExtensionRuntime;
  settings: ReturnType<typeof normalizeExtensionSettings>;
  dataDir: string;
  log: LogSink;
};

let active: Controller | null = null;

const NO_LOG: LogSink = () => {};

function permissionReader(
  context: SidetonePermissionContext | undefined,
): (name: ExtensionPermission) => boolean {
  const has = context && typeof context.has === 'function' ? context.has.bind(context) : null;
  if (has) {
    return (name) => {
      try {
        return has(name) === true;
      } catch {
        return false;
      }
    };
  }
  // Older local hosts pass no permission context; the manifest declares both.
  return () => true;
}

function logLine(entry: ExtensionLogEntry): string {
  const parts: string[] = [];
  if (entry.source) parts.push(entry.source);
  if (entry.soundId) parts.push(entry.soundId);
  if (entry.actionId) parts.push(entry.actionId);
  parts.push(entry.result);
  if (typeof entry.latencyMs === 'number') parts.push(`${entry.latencyMs} ms`);
  return `${parts.join(' ')}: ${entry.message}`;
}

function createShell(
  directory: string,
  dataDir: string,
  settings: ReturnType<typeof normalizeExtensionSettings>,
  password: string,
  isAllowed: (name: ExtensionPermission) => boolean,
  getLog: () => LogSink,
): ShellAdapter {
  const storage: SidetoneShellContext['storage'] = {
    dataDir,
    async getSettings() {
      return { ...settings };
    },
    async setSettings() {
      /* the host owns saved settings and reloads the extension on save */
    },
    async getPerSound() {
      return {};
    },
    async setPerSound() {
      /* per-sound choices are passed with each signal and owned by the host */
    },
    async getSecret(key) {
      return key === 'obsPassword' && password ? password : null;
    },
  };
  return {
    extensionId: EXTENSION_ID,
    version: EXTENSION_VERSION,
    packageRoot: directory,
    dataDir,
    storage,
    onSoundPlay() {
      return () => {};
    },
    async permissions(): Promise<Record<ExtensionPermission, boolean>> {
      return { obs: isAllowed('obs'), 'local-overlay': isAllowed('local-overlay') };
    },
    reportStatus() {
      /* the host owns the status; the runtime only reports onEnable / onSignal */
    },
    log(entry: ExtensionLogEntry) {
      try {
        getLog()(logLine(entry));
      } catch {
        /* a log sink must never break the engine */
      }
    },
    onDisable() {
      return () => {};
    },
  };
}

function readObsPassword(
  settings: ReturnType<typeof normalizeExtensionSettings>,
  dataDir: string,
): string {
  if (!settings.obsPasswordFile) return process.env.SIDETONE_OBS_PASSWORD ?? '';
  const file = path.join(dataDir, path.basename(settings.obsPasswordFile));
  if (!fs.existsSync(file)) {
    throw new CameraFxContractError(
      'INVALID_CONFIG',
      `The OBS password file "${settings.obsPasswordFile}" is missing in the Camera FX data folder.`,
    );
  }
  try {
    return fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  } catch (error) {
    throw new CameraFxContractError(
      'INVALID_CONFIG',
      `The OBS password file "${settings.obsPasswordFile}" could not be read: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export async function onEnable(
  context: SidetoneEnableContext = {},
): Promise<{ status: 'needs_setup' } | void> {
  if (active) await onDisable();
  const directory = typeof context?.directory === 'string' ? context.directory : '';
  if (!directory) throw new CameraFxContractError('INVALID_CONFIG', 'The extension folder is missing.');
  if (!fs.existsSync(path.join(directory, 'overlay', 'overlay.html'))) {
    throw new CameraFxContractError('ASSET_MISSING', 'The overlay assets are missing from the extension folder.');
  }

  const settings = normalizeExtensionSettings(context.settings ?? {});
  const dataDir =
    typeof context.dataDirectory === 'string' && context.dataDirectory.trim()
      ? context.dataDirectory
      : path.join(directory, 'data');
  if (settings.cleanPlateFile) {
    const plate = path.join(dataDir, 'assets', path.basename(settings.cleanPlateFile));
    if (!fs.existsSync(plate)) {
      throw new CameraFxContractError('ASSET_MISSING', `The clean plate file "${settings.cleanPlateFile}" is missing.`);
    }
  }
  const password = readObsPassword(settings, dataDir);
  const isAllowed = permissionReader(context.permissions);
  const sink: LogSink = typeof context.log === 'function' ? context.log : NO_LOG;
  const controller: Controller = {
    runtime: null as unknown as CameraFxExtensionRuntime,
    settings,
    dataDir,
    log: sink,
  };
  const shell = createShell(directory, dataDir, settings, password, isAllowed, () => controller.log);
  const runtime = new CameraFxExtensionRuntime(shell, { overlayDir: path.join(directory, 'overlay') });
  controller.runtime = runtime;
  active = controller;

  await runtime.activate();
  const status = runtime.getStatus();
  if (status.state === 'error' || status.state === 'needs_setup') {
    await runtime.deactivate();
    if (active === controller) active = null;
    if (status.state === 'needs_setup') {
      // Missing permission: the host keeps the extension on as Needs setup.
      return { status: 'needs_setup' };
    }
    const code = knownCode(status.code) ?? 'INVALID_CONFIG';
    const message = status.message || 'Camera FX could not start.';
    controller.log(`startup failed (${code}): ${message}`);
    throw new CameraFxContractError(code, message);
  }
}

export async function onDisable(): Promise<void> {
  const controller = active;
  active = null;
  if (!controller) return;
  try {
    await controller.runtime.deactivate();
  } catch {
    /* disabling must always finish */
  }
}

export async function onSignal(
  signal: unknown,
  context: SidetoneSignalContext = {},
): Promise<boolean> {
  if (!isRecord(signal) || signal.type !== 'sound.play') return false;
  const soundId = typeof signal.soundId === 'string' ? signal.soundId.trim() : '';
  if (!soundId) return false;
  const controller = active;
  if (!controller || !controller.runtime.isActive) return false;
  if (isRecord(context) && typeof context.log === 'function') controller.log = context.log;

  const rawChoice = context && isRecord(context) ? context.choice ?? null : null;
  const isTest =
    context && isRecord(context) && typeof context.test === 'boolean'
      ? context.test
      : soundId === 'test' && rawChoice === null;

  // The Test button sends soundId "test" with choice null and test: true.
  // A normal sound with no choice does nothing and does not touch OBS or the overlay.
  if (rawChoice === null) {
    if (!isTest) return false;
    const result = await controller.runtime.testTrigger({ actionId: controller.settings.testAction });
    if (!result.accepted) {
      const code = playFailureCode(controller.runtime, result);
      throw new CameraFxContractError(code, result.message || 'The test action could not start.');
    }
    return true;
  }

  const choice = normalizeContractChoice(rawChoice);
  if (!choice) return false;

  const event: SoundPlayEvent = {
    type: 'sound.play',
    soundId,
    name: typeof signal.name === 'string' && signal.name.trim() ? signal.name : soundId,
    tags: Array.isArray(signal.tags) ? signal.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    volume: typeof signal.volume === 'number' && Number.isFinite(signal.volume) ? signal.volume : 1,
    source:
      signal.source === 'deck' || signal.source === 'hotkey' || signal.source === 'preview'
        ? signal.source
        : 'ui',
    timestamp: typeof signal.timestamp === 'number' && Number.isFinite(signal.timestamp) ? signal.timestamp : Date.now(),
  };
  await controller.runtime.handlePanelMessage({
    type: 'sidetone:setPerSound',
    soundId,
    choice,
  });
  const result = await controller.runtime.handleSoundPlay(event, { test: isTest });
  if (!result.accepted && result.reason === 'unavailable') {
    const code = playFailureCode(controller.runtime, result);
    throw new CameraFxContractError(code, result.message || 'OBS is not connected.');
  }
  return result.accepted;
}

/** Test helpers for the contract adapter (not used by the SideTone host). */
export function contractSnapshot(): {
  active: boolean;
  actionId: ActionId | null;
  status: ExtensionStatusReport | null;
  dataDir: string | null;
} {
  return {
    active: Boolean(active?.runtime.isActive),
    actionId: active?.settings.testAction ?? null,
    status: active ? active.runtime.getStatus() : null,
    dataDir: active?.dataDir ?? null,
  };
}
