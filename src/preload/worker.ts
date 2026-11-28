/** Preload for the hidden pdf.js rasteriser window. Only task in / results out. */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { RasterMessage, RasterTask } from '../shared/ipc';

contextBridge.exposeInMainWorld('orbitWorker', {
  onTask: (cb: (t: RasterTask) => void) => {
    ipcRenderer.on('raster:task', (_e: IpcRendererEvent, t: RasterTask) => cb(t));
  },
  onCancel: (cb: (id: string) => void) => {
    ipcRenderer.on('raster:cancel', (_e: IpcRendererEvent, id: string) => cb(id));
  },
  send: (m: RasterMessage) => ipcRenderer.send('raster:msg', m),
  ready: () => ipcRenderer.send('raster:ready')
});
