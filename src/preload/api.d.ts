import type { OrbitAPI, RasterMessage, RasterTask } from '../shared/ipc';

declare global {
  interface Window {
    orbit: OrbitAPI;
    orbitWorker: {
      onTask(cb: (t: RasterTask) => void): void;
      onCancel(cb: (id: string) => void): void;
      send(m: RasterMessage): void;
      ready(): void;
    };
  }
}

export {};
