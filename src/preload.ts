/**
 * Preload bridge: exposes the typed CameraFxApi as window.cameraFx.
 * Only IPC goes over the bridge; the renderer has no Node access.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  ActionId,
  AppInfo,
  CameraFxApi,
  CameraFxConfig,
  HostSnapshot,
  PlayResult,
  VcamState,
} from './contracts.js';

type InvokeMethod =
  | 'getSnapshot'
  | 'updateConfig'
  | 'playAction'
  | 'testSound'
  | 'panic'
  | 'reset'
  | 'captureCleanPlate'
  | 'connectObs'
  | 'saveObsPassword'
  | 'clearObsPassword'
  | 'hasObsPassword'
  | 'refreshSidetone'
  | 'openOverlayPreview'
  | 'openExternal'
  | 'getAppInfo'
  | 'getVcamState'
  | 'refreshVcamStatus'
  | 'installVcam'
  | 'uninstallVcam'
  | 'startVirtualCam'
  | 'stopVirtualCam';

function invoke<T>(method: InvokeMethod, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke('camera-fx:invoke', method, args) as Promise<T>;
}

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  if (typeof listener !== 'function') {
    throw new TypeError('listener must be a function');
  }
  const wrapped = (_event: IpcRendererEvent, payload: T): void => {
    listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const api: CameraFxApi = {
  getSnapshot: () => invoke<HostSnapshot>('getSnapshot'),
  onSnapshot: (listener) => subscribe<HostSnapshot>('camera-fx:snapshot', listener),
  onLog: (listener) => subscribe<string>('camera-fx:log', listener),
  updateConfig: (patch: Partial<CameraFxConfig>) => invoke<HostSnapshot>('updateConfig', patch),
  playAction: (actionId: ActionId, opts?: { withSound?: boolean }) =>
    invoke<PlayResult>('playAction', actionId, opts),
  testSound: (soundId: string) => invoke<void>('testSound', soundId),
  panic: () => invoke<void>('panic'),
  reset: () => invoke<HostSnapshot>('reset'),
  captureCleanPlate: () => invoke<HostSnapshot>('captureCleanPlate'),
  connectObs: (password?: string) => invoke<HostSnapshot>('connectObs', password),
  saveObsPassword: (password: string) =>
    invoke<{ storage: 'safeStorage' | 'session-only' }>('saveObsPassword', password),
  clearObsPassword: () => invoke<void>('clearObsPassword'),
  hasObsPassword: () => invoke<boolean>('hasObsPassword'),
  refreshSidetone: () => invoke<HostSnapshot>('refreshSidetone'),
  openOverlayPreview: () => invoke<void>('openOverlayPreview'),
  openExternal: (url: string) => invoke<void>('openExternal', url),
  getAppInfo: () => invoke<AppInfo>('getAppInfo'),
  getVcamState: () => invoke<VcamState>('getVcamState'),
  refreshVcamStatus: () => invoke<VcamState>('refreshVcamStatus'),
  installVcam: () => invoke<VcamState>('installVcam'),
  uninstallVcam: () => invoke<VcamState>('uninstallVcam'),
  startVirtualCam: () => invoke<VcamState>('startVirtualCam'),
  stopVirtualCam: () => invoke<VcamState>('stopVirtualCam'),
};

contextBridge.exposeInMainWorld('cameraFx', api);
