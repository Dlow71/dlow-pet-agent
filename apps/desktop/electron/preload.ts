import { contextBridge, ipcRenderer } from 'electron';
// Only this narrow, serializable interface crosses the isolated renderer boundary.
const events = new Set([
  'host-changed',
  'domain-event',
  'quit-blocked',
  'browser-changed',
  'app-update',
  'terminal-event',
  'office-preview',
]);
contextBridge.exposeInMainWorld(
  'dlowDesktop',
  Object.freeze({
    invoke: (name: string, args: Record<string, unknown> = {}) =>
      ipcRenderer.invoke('dlow:command', name, args),
    on: (name: string, listener: (payload: unknown) => void) => {
      if (!events.has(name)) throw new Error('Unknown desktop event');
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload);
      ipcRenderer.on(`dlow:${name}`, handler);
      return () => ipcRenderer.removeListener(`dlow:${name}`, handler);
    },
  }),
);
