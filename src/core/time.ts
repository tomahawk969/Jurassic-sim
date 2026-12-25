import type { DayPhase, TimeScale } from '../data/types';

const DAY_PHASE_PROGRESS: Record<DayPhase, number> = {
  night: 0.0,
  dawn: 0.25,
  day: 0.5,
  dusk: 0.75,
};

function wrapUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const wrapped = value % 1;
  const normalized = wrapped < 0 ? wrapped + 1 : wrapped;
  return normalized >= 1 ? 0 : normalized;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

/**
 * Fixed-timestep simulation clock with pause, speed multipliers (1x / 10x / 100x),
 * adaptive step sizing at high time scales, accumulator clamping against
 * spiral-of-death stalls, and normalized day progress.
 */
export class SimulationClock {
  static readonly DAY_DURATION_SECONDS = 600;
  static readonly FOREST_START = 0.296;
  private static readonly MAX_REAL_DELTA_SECONDS = 0.1;
  private static readonly MAX_STEPS_PER_FRAME = 120;
  private static readonly MAX_STEPS_PER_FRAME_100X = 16;
  private static readonly STEP_SECONDS_10X = 1 / 10;
  private static readonly STEP_SECONDS_100X = 0.25;

  readonly fixedStepSeconds: number;
  private simTimeSeconds = 0;
  private accumulatorSeconds = 0;
  private dayProgressOffset = 0;
  private paused = false;
  private timeScale: TimeScale = 1;

  constructor(fixedStepSeconds = 1 / 30, private readonly initialDayProgress = 0.25) {
    if (fixedStepSeconds <= 0) {
      throw new Error('SimulationClock fixedStepSeconds must be positive.');
    }
    this.fixedStepSeconds = fixedStepSeconds;
  }

  getSimTime(): number {
    return this.simTimeSeconds;
  }

  isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  togglePause(): boolean {
    this.paused = !this.paused;
    return this.paused;
  }

  getTimeScale(): TimeScale {
    return this.timeScale;
  }

  setTimeScale(scale: TimeScale): void {
    this.timeScale = scale;
  }

  /**
   * Returns 0 when paused, otherwise the active time multiplier.
   */
  getEffectiveScale(): number {
    return this.paused ? 0 : this.timeScale;
  }

  /**
   * Returns the active fixed simulation step size in seconds for the current
   * time scale (1x: `fixedStepSeconds`, 10x: `max(fixedStepSeconds, 0.1)`,
   * 100x: `max(fixedStepSeconds, 0.25)`).
   */
  getEffectiveStepSeconds(): number {
    if (this.timeScale >= 100) {
      return Math.max(
        this.fixedStepSeconds,
        SimulationClock.STEP_SECONDS_100X,
      );
    }
    if (this.timeScale >= 10) {
      return Math.max(
        this.fixedStepSeconds,
        SimulationClock.STEP_SECONDS_10X,
      );
    }
    return this.fixedStepSeconds;
  }

  private getMaxStepsPerFrame(): number {
    return this.timeScale >= 100
      ? SimulationClock.MAX_STEPS_PER_FRAME_100X
      : SimulationClock.MAX_STEPS_PER_FRAME;
  }

  /**
   * Returns normalized [0, 1) progress through the current simulation day,
   * starting at the configured time (default 0.25) when simTime is 0 and
   * shifted by any manual time-of-day offset.
   */
  getDayProgress(): number {
    const base =
      this.simTimeSeconds / SimulationClock.DAY_DURATION_SECONDS +
      this.initialDayProgress +
      this.dayProgressOffset;
    return wrapUnit(base);
  }

  /**
   * Adjusts only the visual day-progress offset so `getDayProgress()` immediately
   * returns `progress` wrapped to [0, 1), leaving monotonic `simTimeSeconds` untouched.
   */
  setDayProgress(progress: number): void {
    const target = wrapUnit(progress);
    const base =
      this.simTimeSeconds / SimulationClock.DAY_DURATION_SECONDS +
      this.initialDayProgress;
    this.dayProgressOffset = wrapUnit(target - base);
  }

  /**
   * Jumps the visual day-progress offset to the canonical progress for a day phase:
   * night 0.0, dawn 0.25, day 0.5, dusk 0.75.
   */
  jumpToDayPhase(phase: DayPhase): void {
    this.setDayProgress(DAY_PHASE_PROGRESS[phase]);
  }

  /**
   * Advances simulation time using a clamped real-time delta and invokes
   * `onFixedStep(dt, isLastStep)` for each fixed step elapsed, using adaptive
   * step sizing at 10x and 100x. Returns interpolation alpha in [0, 1]
   * normalized to the active step size.
   */
  advance(
    realDeltaSeconds: number,
    onFixedStep: (dt: number, isLastStep: boolean) => void,
  ): number {
    const stepDt = this.getEffectiveStepSeconds();
    if (
      this.paused ||
      !Number.isFinite(realDeltaSeconds) ||
      realDeltaSeconds <= 0
    ) {
      return clamp01(this.accumulatorSeconds / stepDt);
    }

    const clampedReal = Math.min(
      realDeltaSeconds,
      SimulationClock.MAX_REAL_DELTA_SECONDS,
    );
    this.accumulatorSeconds += clampedReal * this.timeScale;

    const maxSteps = this.getMaxStepsPerFrame();
    let steps = 0;
    while (this.accumulatorSeconds >= stepDt && steps < maxSteps) {
      const nextAccumulator = this.accumulatorSeconds - stepDt;
      const nextSteps = steps + 1;
      const isLastStep = nextAccumulator < stepDt || nextSteps >= maxSteps;
      this.simTimeSeconds += stepDt;
      onFixedStep(stepDt, isLastStep);
      this.accumulatorSeconds = nextAccumulator;
      steps = nextSteps;
    }

    if (steps >= maxSteps) {
      // Drop leftover backlog if frame rate cannot keep up at high speed.
      this.accumulatorSeconds = 0;
    }

    return clamp01(this.accumulatorSeconds / stepDt);
  }
}
