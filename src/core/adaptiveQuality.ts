import type { QualityLevel } from '../data/types';

export interface AdaptiveQualityOptions {
  /** Average FPS below this value counts as too slow. */
  minFps?: number;
  /** How long the average must be measured before a decision is made. */
  windowSeconds?: number;
  /** Frames are ignored for this long after start, reset, or a quality change. */
  warmupSeconds?: number;
  /** Minimum time between two automatic quality changes. */
  cooldownSeconds?: number;
  /** A frame longer than this is a stall (hidden tab, loading), not steady load. */
  stallSeconds?: number;
  /** Context losses within this period count together. */
  contextLossWindowSeconds?: number;
  /** This many context losses inside the period trigger a downgrade. */
  contextLossLimit?: number;
}

const LEVELS_HIGH_TO_LOW: readonly QualityLevel[] = ['high', 'medium', 'low'];

/**
 * Returns the next lower quality level, or null when already at the lowest.
 */
export function lowerQuality(level: QualityLevel): QualityLevel | null {
  const index = LEVELS_HIGH_TO_LOW.indexOf(level);
  if (index < 0 || index >= LEVELS_HIGH_TO_LOW.length - 1) {
    return null;
  }
  return LEVELS_HIGH_TO_LOW[index + 1];
}

/**
 * Lowers graphics quality one step at a time when the frame rate stays low.
 *
 * It only ever goes down: raising quality automatically tends to oscillate.
 * The class has no dependency on the browser so it can be unit tested.
 */
export class AdaptiveQuality {
  private readonly minFps: number;
  private readonly windowSeconds: number;
  private readonly warmupSeconds: number;
  private readonly cooldownSeconds: number;
  private readonly stallSeconds: number;
  private readonly contextLossWindowSeconds: number;
  private readonly contextLossLimit: number;

  private enabled = true;
  private warmupLeft: number;
  private cooldownLeft = 0;
  private windowTime = 0;
  private windowFrames = 0;
  private contextLossTimes: number[] = [];

  constructor(options: AdaptiveQualityOptions = {}) {
    this.minFps = options.minFps ?? 24;
    this.windowSeconds = options.windowSeconds ?? 3;
    this.warmupSeconds = options.warmupSeconds ?? 4;
    this.cooldownSeconds = options.cooldownSeconds ?? 10;
    this.stallSeconds = options.stallSeconds ?? 0.5;
    this.contextLossWindowSeconds = options.contextLossWindowSeconds ?? 60;
    this.contextLossLimit = options.contextLossLimit ?? 2;
    this.warmupLeft = this.warmupSeconds;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Stops automatic changes, for example after the user picks a level. */
  disable(): void {
    this.enabled = false;
    this.resetWindow();
  }

  /** Starts a new warm-up period, for example after the world is rebuilt. */
  reset(): void {
    this.warmupLeft = this.warmupSeconds;
    this.resetWindow();
  }

  /**
   * Feeds one rendered frame. Returns a lower level when quality should drop.
   *
   * @param frameSeconds Real time of the last frame.
   * @param current The quality level in use.
   * @param active False while the slowdown cannot be fixed by graphics
   *   settings, such as when the simulation runs at 10x or 100x speed.
   */
  update(
    frameSeconds: number,
    current: QualityLevel,
    active = true,
  ): QualityLevel | null {
    if (!this.enabled || !Number.isFinite(frameSeconds) || frameSeconds <= 0) {
      return null;
    }
    if (frameSeconds > this.stallSeconds) {
      this.resetWindow();
      return null;
    }

    this.cooldownLeft = Math.max(0, this.cooldownLeft - frameSeconds);
    if (this.warmupLeft > 0) {
      this.warmupLeft -= frameSeconds;
      return null;
    }
    if (!active) {
      this.resetWindow();
      return null;
    }

    this.windowTime += frameSeconds;
    this.windowFrames += 1;
    if (this.windowTime < this.windowSeconds) {
      return null;
    }

    const fps = this.windowFrames / this.windowTime;
    this.resetWindow();
    if (fps >= this.minFps || this.cooldownLeft > 0) {
      return null;
    }
    return this.applyDowngrade(current);
  }

  /**
   * Records that the graphics context was lost and restored. Repeated losses
   * in a short time usually mean the GPU is short of memory, so this returns
   * a lower level once the limit is reached.
   *
   * @param nowSeconds Any steadily increasing clock, in seconds.
   */
  registerContextLoss(
    nowSeconds: number,
    current: QualityLevel,
  ): QualityLevel | null {
    this.contextLossTimes = this.contextLossTimes.filter(
      (time) => nowSeconds - time <= this.contextLossWindowSeconds,
    );
    this.contextLossTimes.push(nowSeconds);
    if (!this.enabled || this.contextLossTimes.length < this.contextLossLimit) {
      return null;
    }
    this.contextLossTimes = [];
    return this.applyDowngrade(current);
  }

  private applyDowngrade(current: QualityLevel): QualityLevel | null {
    const next = lowerQuality(current);
    if (next === null) {
      return null;
    }
    this.cooldownLeft = this.cooldownSeconds;
    this.warmupLeft = this.warmupSeconds;
    this.resetWindow();
    return next;
  }

  private resetWindow(): void {
    this.windowTime = 0;
    this.windowFrames = 0;
  }
}
