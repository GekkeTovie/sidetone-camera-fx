/**
 * Preload for the hidden virtual camera capture page.
 * It exposes only frame upload and a tiny status/error channel to the main
 * process; the page has no Node or filesystem access.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('vcam', {
  sendFrame: (buffer: ArrayBuffer): void => {
    ipcRenderer.send('vcam:frame', buffer);
  },
  log: (message: unknown): void => {
    ipcRenderer.send('vcam:log', String(message));
  },
  fail: (message: unknown): void => {
    ipcRenderer.send('vcam:error', String(message));
  },
});
