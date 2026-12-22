/**
 * Adapter for the real Sidetone extension host API on the
 * `extensions-panel-secrets` branch:
 *
 *   export async function onEnable(context)
 *     // context = { id, version, directory, dataDirectory, settings, permissions, log,
 *     //             getSecret, setSecret, deleteSecret }
 *     // may return { status: 'needs_setup' }
 *   export async function onDisable()
 *   export function onSignal(signal, { choice, test, dataDirectory, permissions, log, ... })
 *   export function onPanelMessage(message, { dataDirectory, permissions, log, post, ... })
 *
 * A throw of an Error with a known `code` (and optional boolean `recoverable`)
 * keeps that code in the host. The host owns `off | ready | needs_setup | error`.
 * This file wraps the shared CameraFxExtensionRuntime with an in-memory shell
 * adapter; settings, per-sound choices, the data folder, permissions, secrets
 * and the log channel all come from the host context.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  ActionId,
  CustomPreset,
  ExtensionLogEntry,
  ExtensionPermission,
  ExtensionStatusReport,
  HostPanelNotice,
  HostPanelState,
  PlayResult,
  SidetoneShellContext,
  SoundPlayEvent,
  VcamStatus,
} from '../contracts.js';
import { isActionId } from '../core/actions.js';
import {
  MAX_PRESETS,
  loadPresets,
  normalizeCustomPreset,
  normalizePresetList,
  savePresets,
  uniquePresetId,
} from '../core/presets.js';
import { getVcamStatus, runVcamAction } from '../vcam/setup.js';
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

/** Upstream 1.2.0 read-only secret handle: context.secrets.get(name). */
export type SidetoneSecretsContext = {
  get?: (key: string) => Promise<string | null> | string | null;
};

/** Older fork hosts also expose setters for the panel; upstream uses its own form. */
export type SidetoneSecretContext = {
  getSecret?: (key: string) => Promise<string | null> | string | null;
  setSecret?: (key: string, value: string) => Promise<void> | void;
  deleteSecret?: (key: string) => Promise<void> | void;
  secrets?: SidetoneSecretsContext;
};

export type SidetoneEnableContext = SidetoneSecretContext & {
  id?: string;
  version?: string;
  directory?: string;
  dataDirectory?: string;
  settings?: Record<string, unknown>;
  permissions?: SidetonePermissionContext;
  log?: (message: unknown) => void;
};

export type SidetoneSignalContext = SidetoneSecretContext & {
  choice?: Record<string, unknown> | null;
  test?: boolean;
  dataDirectory?: string;
  permissions?: SidetonePermissionContext;
  log?: (message: unknown) => void;
};

export type SidetonePanelContext = SidetoneSecretContext & {
  dataDirectory?: string;
  permissions?: SidetonePermissionContext;
  log?: (message: unknown) => void;
  post?: (message: unknown) => boolean;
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

// Upstream 1.2.0 requires lowercase secret names. The fork stored the same
// secret as "obsPassword" in 0.4.0; read that as a migration fallback.
const OBS_PASSWORD_SECRET = 'obs-password';
const LEGACY_OBS_PASSWORD_SECRET = 'obsPassword';
const OBS_PASSWORD_MAX_LENGTH = 4096;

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

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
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
  directory: string;
  dataDir: string;
  log: LogSink;
  hasPassword: boolean;
  vcam: VcamStatus | null;
  presets: CustomPreset[];
  panelPost: ((message: unknown) => boolean) | null;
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

/**
 * Reads a secret from the host store only. Supports upstream 1.2.0
 * context.secrets.get(name) and the older fork top-level getSecret(key).
 * Returns null when it is missing or unreadable.
 */
async function readHostSecret(
  context: SidetoneSecretContext,
  key: string,
): Promise<string | null> {
  if (context.secrets && typeof context.secrets.get === 'function') {
    try {
      const value = await context.secrets.get(key);
      if (typeof value === 'string' && value) return value;
    } catch {
      /* undeclared or unreadable: fall through to the legacy getter */
    }
  }
  if (typeof context.getSecret !== 'function') return null;
  try {
    const value = await context.getSecret(key);
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}

async function readObsPasswordSecret(context: SidetoneSecretContext): Promise<string | null> {
  for (const key of [OBS_PASSWORD_SECRET, LEGACY_OBS_PASSWORD_SECRET]) {
    const value = await readHostSecret(context, key);
    if (value !== null) return value;
  }
  return null;
}

function panelStateFor(controller: Controller): HostPanelState {
  return {
    version: EXTENSION_VERSION,
    status: controller.runtime.getStatus(),
    overlayUrl: controller.runtime.getOverlayUrl(),
    hasPassword: controller.hasPassword,
    testAction: controller.settings.testAction,
    vcam: controller.vcam,
    settings: { ...controller.settings },
    presets: controller.presets,
    activity: controller.runtime.getLog(),
  };
}

function postPanel(controller: Controller, message: unknown): boolean {
  if (!controller.panelPost) return false;
  try {
    return controller.panelPost(message) === true;
  } catch {
    return false;
  }
}

function sendPanelState(controller: Controller): void {
  postPanel(controller, { type: 'state', payload: panelStateFor(controller) });
}

function sendPanelNotice(
  controller: Controller,
  message: string,
  kind: HostPanelNotice['kind'] = 'info',
): void {
  postPanel(controller, { type: 'notice', payload: { message, kind } });
}

function createShell(
  directory: string,
  dataDir: string,
  settings: ReturnType<typeof normalizeExtensionSettings>,
  isAllowed: (name: ExtensionPermission) => boolean,
  getLog: () => LogSink,
  context: SidetoneEnableContext,
  onStatus: (status: ExtensionStatusReport) => void,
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
      if (key === OBS_PASSWORD_SECRET || key === LEGACY_OBS_PASSWORD_SECRET) {
        const password = await readObsPasswordSecret(context);
        return password ?? process.env.SIDETONE_OBS_PASSWORD ?? null;
      }
      return readHostSecret(context, key);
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
    reportStatus(status) {
      try {
        onStatus(status);
      } catch {
        /* a status listener must never break the engine */
      }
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
  const isAllowed = permissionReader(context.permissions);
  const sink: LogSink = typeof context.log === 'function' ? context.log : NO_LOG;
  const controller: Controller = {
    runtime: null as unknown as CameraFxExtensionRuntime,
    settings,
    directory,
    dataDir,
    log: sink,
    hasPassword: (await readObsPasswordSecret(context)) !== null,
    vcam: null,
    presets: loadPresets(dataDir),
    panelPost: null,
  };
  const shell = createShell(
    directory,
    dataDir,
    settings,
    isAllowed,
    () => controller.log,
    context,
    () => {
      sendPanelState(controller);
    },
  );
  const runtime = new CameraFxExtensionRuntime(shell, {
    overlayDir: path.join(directory, 'overlay'),
    presets: controller.presets,
  });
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

  // The virtual camera filter lives outside the extension folder (it is
  // registered machine-wide from Program Files). Upstream 1.2.0 has no install
  // hook, so report the status clearly in the host log instead of failing
  // silently. Installation is done with virtualcam\install-vcam.cmd or the
  // companion/panel buttons; no secret or OBS state is touched here.
  try {
    controller.vcam = await getVcamStatus(directory);
    if (controller.vcam.supported) {
      if (controller.vcam.installed && controller.vcam.complete) {
        controller.log(`[vcam] Virtual camera registered: ${controller.vcam.dll64 ?? controller.vcam.target}`);
      } else {
        controller.log(
          '[vcam] Virtual camera filter is not registered. Run virtualcam\\install-vcam.cmd as administrator (UAC prompt) or use the companion Install button. Until then no OBS Virtual Camera device exists; without a frame writer apps only see the bundled placeholder.',
        );
      }
    }
  } catch {
    controller.vcam = null;
  }
}

export async function onDisable(): Promise<void> {
  const controller = active;
  active = null;
  if (!controller) return;
  controller.panelPost = null;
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

  // The Test button sends soundId "test" with test: true. With a chosen sound the
  // host also passes that sound's saved choice. Without a choice the test uses
  // the configured testAction.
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

export async function onPanelMessage(
  message: unknown,
  context: SidetonePanelContext = {},
): Promise<boolean> {
  if (!isRecord(message) || typeof message.type !== 'string') return false;
  const controller = active;
  if (!controller || !controller.runtime.isActive) return false;
  if (isRecord(context) && typeof context.log === 'function') controller.log = context.log;
  if (isRecord(context) && typeof context.post === 'function') {
    const post = context.post;
    controller.panelPost = (out) => post(out) === true;
  }
  const payload = isRecord(message.payload) ? message.payload : {};

  switch (message.type) {
    case 'ready':
    case 'refresh':
      sendPanelState(controller);
      return true;

    case 'vcamStatus':
    case 'vcamRefresh':
      controller.vcam = await getVcamStatus(controller.directory);
      sendPanelState(controller);
      return true;

    case 'vcamInstall': {
      try {
        await runVcamAction(controller.directory, 'install');
        controller.vcam = await getVcamStatus(controller.directory);
        sendPanelState(controller);
        sendPanelNotice(controller, 'Virtual camera installed. Restart apps that already listed cameras.', 'ok');
      } catch (error) {
        controller.vcam = await getVcamStatus(controller.directory);
        sendPanelState(controller);
        sendPanelNotice(controller, `Virtual camera install failed: ${errorText(error)}`, 'error');
      }
      return true;
    }

    case 'vcamUninstall': {
      try {
        await runVcamAction(controller.directory, 'uninstall');
        controller.vcam = await getVcamStatus(controller.directory);
        sendPanelState(controller);
        sendPanelNotice(controller, 'Virtual camera unregistered and removed.', 'ok');
      } catch (error) {
        controller.vcam = await getVcamStatus(controller.directory);
        sendPanelState(controller);
        sendPanelNotice(controller, `Virtual camera removal failed: ${errorText(error)}`, 'error');
      }
      return true;
    }

    case 'test': {
      const actionId: ActionId = isActionId(payload.actionId)
        ? payload.actionId
        : controller.settings.testAction;
      const result = await controller.runtime.testTrigger({ actionId });
      sendPanelState(controller);
      sendPanelNotice(
        controller,
        result.message || (result.accepted ? 'Test action started.' : 'Test action failed.'),
        result.accepted ? 'ok' : 'error',
      );
      return result.accepted;
    }

    case 'testPreset': {
      const draft = normalizeCustomPreset(payload.preset);
      if (!draft) {
        sendPanelNotice(controller, 'That preset is not valid. Check the name, colours and timing.', 'error');
        return false;
      }
      const result = await controller.runtime.testChoice({
        actionId: 'custom',
        options: {
          preset: draft.id,
          customPreset: draft,
          durationMs: draft.durationMs,
          overlayOffsetMs: draft.offsetMs,
        },
      });
      sendPanelState(controller);
      sendPanelNotice(
        controller,
        result.message || (result.accepted ? 'Preset test started.' : 'Preset test failed.'),
        result.accepted ? 'ok' : 'error',
      );
      return result.accepted;
    }

    case 'savePreset': {
      const rawPreset = isRecord(payload.preset) ? payload.preset : null;
      const normalized = normalizeCustomPreset(rawPreset);
      if (!rawPreset || !normalized) {
        sendPanelNotice(controller, 'That preset is not valid. Check the name, colours and timing.', 'error');
        return false;
      }
      const requestedId = typeof rawPreset.id === 'string' && rawPreset.id.trim() ? normalized.id : '';
      const next = controller.presets.slice();
      const existingIndex = requestedId ? next.findIndex((entry) => entry.id === requestedId) : -1;
      if (existingIndex >= 0) {
        next[existingIndex] = normalized;
      } else {
        if (next.length >= MAX_PRESETS) {
          sendPanelNotice(controller, `You can keep at most ${MAX_PRESETS} presets. Delete one first.`, 'error');
          return false;
        }
        const id = uniquePresetId(normalized.id, next);
        next.push({ ...normalized, id });
      }
      try {
        controller.presets = savePresets(controller.dataDir, next);
        controller.runtime.setPresets(controller.presets);
        sendPanelState(controller);
        sendPanelNotice(
          controller,
          existingIndex >= 0 ? `Preset "${normalized.name}" saved.` : `Preset "${normalized.name}" saved. Use its code in SideTone's Per sound section.`,
          'ok',
        );
      } catch (error) {
        sendPanelNotice(controller, `Could not save the preset: ${errorText(error)}`, 'error');
        return false;
      }
      return true;
    }

    case 'deletePreset': {
      const id = typeof payload.id === 'string' ? payload.id.trim() : '';
      const before = controller.presets.length;
      const next = controller.presets.filter((entry) => entry.id !== id);
      if (!id || next.length === before) {
        sendPanelNotice(controller, 'That preset was not found.', 'error');
        return false;
      }
      try {
        controller.presets = savePresets(controller.dataDir, next);
        controller.runtime.setPresets(controller.presets);
        sendPanelState(controller);
        sendPanelNotice(controller, 'Preset deleted.', 'ok');
      } catch (error) {
        sendPanelNotice(controller, `Could not delete the preset: ${errorText(error)}`, 'error');
        return false;
      }
      return true;
    }

    case 'testSound': {
      const soundId = typeof payload.soundId === 'string' ? payload.soundId.trim().slice(0, 200) : '';
      if (!soundId) {
        sendPanelNotice(controller, 'Choose a recent sound first.', 'error');
        return false;
      }
      const result = await controller.runtime.testTrigger({ soundId });
      sendPanelState(controller);
      sendPanelNotice(
        controller,
        result.message || (result.accepted ? 'Test sound started.' : 'Test sound failed.'),
        result.accepted ? 'ok' : 'error',
      );
      return result.accepted;
    }

    case 'captureCleanPlate': {
      try {
        await controller.runtime.captureCleanPlate();
        sendPanelState(controller);
        sendPanelNotice(controller, 'Clean plate captured.', 'ok');
      } catch (error) {
        sendPanelState(controller);
        sendPanelNotice(controller, `Clean plate capture failed: ${errorText(error)}`, 'error');
      }
      return true;
    }

    case 'setObsPassword': {
      const password = typeof payload.password === 'string' ? payload.password : '';
      if (!password || password.length > OBS_PASSWORD_MAX_LENGTH) {
        throw new CameraFxContractError(
          'INVALID_CONFIG',
          `Enter an OBS password of 1 to ${OBS_PASSWORD_MAX_LENGTH} characters.`,
        );
      }
      if (typeof context.setSecret !== 'function') {
        throw new CameraFxContractError('INVALID_CONFIG', 'Secret storage is not available to this extension.');
      }
      try {
        await context.setSecret(OBS_PASSWORD_SECRET, password);
      } catch (error) {
        throw new CameraFxContractError(
          'INVALID_CONFIG',
          `Could not store the OBS password: ${errorText(error)}`,
        );
      }
      controller.hasPassword = true;
      await controller.runtime.updateObsPassword(password);
      sendPanelState(controller);
      sendPanelNotice(controller, 'OBS password stored. Reconnecting to OBS.', 'ok');
      return true;
    }

    case 'clearObsPassword': {
      if (typeof context.deleteSecret !== 'function') {
        throw new CameraFxContractError('INVALID_CONFIG', 'Secret storage is not available to this extension.');
      }
      try {
        await context.deleteSecret(OBS_PASSWORD_SECRET);
      } catch (error) {
        throw new CameraFxContractError(
          'INVALID_CONFIG',
          `Could not remove the OBS password: ${errorText(error)}`,
        );
      }
      controller.hasPassword = false;
      await controller.runtime.updateObsPassword(process.env.SIDETONE_OBS_PASSWORD ?? '');
      sendPanelState(controller);
      sendPanelNotice(controller, 'Stored OBS password removed.', 'ok');
      return true;
    }

    default:
      return false;
  }
}

/** Test helpers for the contract adapter (not used by the SideTone host). */
export function contractSnapshot(): {
  active: boolean;
  actionId: ActionId | null;
  status: ExtensionStatusReport | null;
  dataDir: string | null;
  presets: CustomPreset[];
} {
  return {
    active: Boolean(active?.runtime.isActive),
    actionId: active?.settings.testAction ?? null,
    status: active ? active.runtime.getStatus() : null,
    dataDir: active?.dataDir ?? null,
    presets: active ? normalizePresetList(active.presets) : [],
  };
}
