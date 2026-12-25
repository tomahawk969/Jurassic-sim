import type { SimulationClock } from './time';

export interface GameLoopCallbacks {
  onFixedUpdate: (dt: number, isLastStep: boolean) => void;
  onRender: (alpha: number, realDelta: number) => void;
}

/**
 * Drives the browser animation loop using requestAnimationFrame, decoupling
 * fixed-timestep simulation ticks from variable-rate frame rendering.
 */
export class GameLoop {
  private readonly clock: SimulationClock;
  private readonly callbacks: GameLoopCallbacks;

  private running = false;
  private rafId: number | null = null;
  private lastTimestampMs = 0;
  private fps = 0;
  private fpsFrameCount = 0;
  private fpsAccumulatorSeconds = 0;

  constructor(clock: SimulationClock, callbacks: GameLoopCallbacks) {
    this.clock = clock;
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.lastTimestampMs = performance.now();
    this.fpsFrameCount = 0;
    this.fpsAccumulatorSeconds = 0;
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  stop(): void {
    if (!this.running) {
      return;
    }
    this.running = false;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  getFps(): number {
    return this.fps;
  }

  private readonly tick = (timestampMs: number): void => {
    if (!this.running) {
      return;
    }

    const realDeltaSeconds = Math.max(
      0,
      (timestampMs - this.lastTimestampMs) / 1000,
    );
    this.lastTimestampMs = timestampMs;

    this.fpsFrameCount += 1;
    this.fpsAccumulatorSeconds += realDeltaSeconds;
    if (this.fpsAccumulatorSeconds >= 0.5) {
      this.fps = Math.round(this.fpsFrameCount / this.fpsAccumulatorSeconds);
      this.fpsFrameCount = 0;
      this.fpsAccumulatorSeconds = 0;
    }

    const alpha = this.clock.advance(
      realDeltaSeconds,
      this.callbacks.onFixedUpdate,
    );
    this.callbacks.onRender(alpha, realDeltaSeconds);

    if (this.running) {
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  };
}
