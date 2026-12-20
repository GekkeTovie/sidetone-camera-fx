/**
 * Adapter for the real Sidetone extension host API on the
 * `extensions-infrastructure` branch:
 *
 *   export async function onEnable(context)   // context = { id, version, directory, settings }
 *   export async function onDisable()
 *   export function onSignal(signal, { choice })
 *
 * The host gives the extension settings and one per-sound choice per signal.
 * It has no storage, secret, permission, status or log callbacks yet. This file
 * wraps the shared CameraFxExtensionRuntime with an in-memory shell adapter and
 * maps failures to the agreed error codes in the thrown Error message. The host
 * turns a throw into its own LOAD_FAILED error; see docs/FEEDBACK-FOR-DOLFIJN004.md.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  ActionId,
  ExtensionLogEntry,
  ExtensionPermission,
  ExtensionStatusReport,
  PerSoundChoice,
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

export type SidetoneEnableContext = {
  id?: string;
  version?: string;
  directory?: string;
  settings?: Record<string, unknown>;
};

export type SidetoneSignalContext = {
  choice?: Record<string, unknown> | null;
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

/** Error with one of the agreed extension error codes. The code is also in the message. */
export class CameraFxContractError extends Error {
  readonly code: SidetoneContractErrorCode;

  constructor(code: SidetoneContractErrorCode, message: string) {
    const clean = String(message || code).replace(/\s+/g, ' ').trim();
    super(clean.startsWith(code) ? clean : `${code}: ${clean}`);
    this.name = 'CameraFxContractError';
    this.code = code;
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

type Controller = {
  runtime: CameraFxExtensionRuntime;
  settings: ReturnType<typeof normalizeExtensionSettings>;
  dataDir: string;
};

let active: Controller | null = null;

function createShell(
  directory: string,
  settings: ReturnType<typeof normalizeExtensionSettings>,
  initialPerSound: Record<string, PerSoundChoice>,
  password: string,
): ShellAdapter {
  const dataDir = path.join(directory, 'data');
  const perSound: Record<string, PerSoundChoice> = { ...initialPerSound };
  const storage: SidetoneShellContext['storage'] = {
    dataDir,
    async getSettings() {
      return { ...settings };
    },
    async setSettings() {
      /* the host owns saved settings; the running instance keeps its copy */
    },
    async getPerSound() {
      return { ...perSound };
    },
    async setPerSound(soundId, choice) {
      if (choice) perSound[soundId] = choice;
      else delete perSound[soundId];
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
      // SideTone shows the manifest permissions; the branch has no grant query yet.
      return { obs: true, 'local-overlay': true };
    },
    reportStatus() {
      /* the branch has no extension status channel; the runtime keeps its own status */
    },
    log(_entry: ExtensionLogEntry) {
      /* the branch has no extension log channel; keep logs silent */
    },
    onDisable() {
      return () => {};
    },
  };
}

export async function onEnable(context: SidetoneEnableContext = {}): Promise<void> {
  if (active) await onDisable();
  const directory = typeof context?.directory === 'string' ? context.directory : '';
  if (!directory) throw new CameraFxContractError('INVALID_CONFIG', 'The extension folder is missing.');
  if (!fs.existsSync(path.join(directory, 'overlay', 'overlay.html'))) {
    throw new CameraFxContractError('ASSET_MISSING', 'The overlay assets are missing from the extension folder.');
  }

  const settings = normalizeExtensionSettings(context.settings ?? {});
  const dataDir = path.join(directory, 'data');
  if (settings.cleanPlateFile) {
    const plate = path.join(dataDir, 'assets', path.basename(settings.cleanPlateFile));
    if (!fs.existsSync(plate)) {
      throw new CameraFxContractError('ASSET_MISSING', `The clean plate file "${settings.cleanPlateFile}" is missing.`);
    }
  }

  const password = process.env.SIDETONE_OBS_PASSWORD ?? '';
  const shell = createShell(directory, settings, {}, password);
  const runtime = new CameraFxExtensionRuntime(shell, { overlayDir: path.join(directory, 'overlay') });
  const controller: Controller = { runtime, settings, dataDir };
  active = controller;

  await runtime.activate();
  const status = runtime.getStatus();
  if (status.state === 'error' || status.state === 'needs_setup') {
    await runtime.deactivate();
    if (active === controller) active = null;
    const code = knownCode(status.code) ?? 'INVALID_CONFIG';
    throw new CameraFxContractError(code, status.message || 'Camera FX could not start.');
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

  const rawChoice = context && isRecord(context) ? context.choice ?? null : null;

  // The Test button sends soundId "test" with choice null. A normal sound with
  // no choice does nothing and does not touch OBS or the overlay.
  if (rawChoice === null) {
    if (soundId !== 'test') return false;
    const result = await controller.runtime.testTrigger({ actionId: controller.settings.testAction });
    if (!result.accepted) {
      const code = playFailureCode(controller.runtime, result);
      throw new CameraFxContractError(code, result.message || 'The test action could not start.');
    }
    return true;
  }

  const choice = normalizeContractChoice(rawChoice);
  if (!choice) return false;

  await controller.runtime.handlePanelMessage({
    type: 'sidetone:setPerSound',
    soundId,
    choice,
  });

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
  const result = await controller.runtime.handleSoundPlay(event);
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
