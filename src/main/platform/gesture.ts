/**
 * Modifier+drag detection through a global input hook (uiohook-napi).
 *
 * The hook only *detects* that the user started dragging with the modifier held. It never reads
 * drag payloads (macOS does not allow that). Orbit then shows the ring as a real drop target, and
 * the operating system delivers file paths through ordinary drag-and-drop when the user releases
 * over a slice. If the drag was not a file drag, the ring simply closes on mouse-up.
 */
import type { GestureModifier } from '@shared/types';

interface HookEvent {
  button?: number;
  x: number;
  y: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

interface Hook {
  on(event: 'mousedown' | 'mouseup' | 'mousedrag', cb: (e: HookEvent) => void): void;
  removeAllListeners(event?: string): void;
  start(): void;
  stop(): void;
}

const THRESHOLD_PX = 14;

export class GestureDetector {
  private hook: Hook | null = null;
  private running = false;
  private armed: { x: number; y: number } | null = null;
  private fired = false;

  constructor(
    private onTrigger: () => void,
    private onRelease: () => void
  ) {}

  private held(e: HookEvent, m: GestureModifier): boolean {
    return m === 'ctrl' ? e.ctrlKey : m === 'alt' ? e.altKey : m === 'shift' ? e.shiftKey : e.metaKey;
  }

  /** Starts the hook. Returns false if the native module could not be loaded. */
  start(modifier: GestureModifier): boolean {
    this.stop();
    try {
      // Loaded lazily: the hook is only needed when the gesture is enabled.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require('uiohook-napi') as { uIOhook: Hook };
      this.hook = mod.uIOhook;
    } catch (e) {
      console.error('[gesture] uiohook unavailable', e);
      return false;
    }
    const hook = this.hook;
    hook.on('mousedown', (e) => {
      if (e.button === 1 && this.held(e, modifier)) {
        this.armed = { x: e.x, y: e.y };
        this.fired = false;
      } else {
        this.armed = null;
      }
    });
    hook.on('mousedrag', (e) => {
      if (!this.armed || this.fired) return;
      if (!this.held(e, modifier)) {
        this.armed = null;
        return;
      }
      if (Math.hypot(e.x - this.armed.x, e.y - this.armed.y) >= THRESHOLD_PX) {
        this.fired = true;
        this.onTrigger();
      }
    });
    hook.on('mouseup', (e) => {
      if (e.button !== 1) return;
      const wasFired = this.fired;
      this.armed = null;
      this.fired = false;
      if (wasFired) this.onRelease();
    });
    try {
      hook.start();
      this.running = true;
      return true;
    } catch (e) {
      console.error('[gesture] failed to start hook', e);
      hook.removeAllListeners();
      this.hook = null;
      return false;
    }
  }

  stop(): void {
    if (this.hook) {
      this.hook.removeAllListeners('mousedown');
      this.hook.removeAllListeners('mousedrag');
      this.hook.removeAllListeners('mouseup');
      if (this.running) {
        try {
          this.hook.stop();
        } catch {
          /* ignore */
        }
      }
    }
    this.running = false;
    this.armed = null;
    this.fired = false;
  }

  isRunning(): boolean {
    return this.running;
  }
}
