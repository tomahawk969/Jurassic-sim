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

/**
 * Fixed-timestep simulation clock with pause, speed multipliers (1x / 10x / 100x),
 * accumulator clamping against spiral-of-death stalls, and normalized day progress.
 */
export class SimulationClock {
  static readonly DAY_DURATION_SECONDS = 600;
  static readonly FOREST_START = 0.296;
  private static readonly MAX_REAL_DELTA_SECONDS = 0.1;
  private static readonly MAX_STEPS_PER_FRAME = 120;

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
   * `onFixedStep` for each fixed step elapsed. Returns the interpolation alpha
   * in [0, 1) for smooth rendering between fixed ticks.
   */
  advance(
    realDeltaSeconds: number,
    onFixedStep: (dt: number) => void,
  ): number {
    if (this.paused || realDeltaSeconds <= 0) {
      return this.accumulatorSeconds / this.fixedStepSeconds;
    }

    const clampedReal = Math.min(
      realDeltaSeconds,
      SimulationClock.MAX_REAL_DELTA_SECONDS,
    );
    this.accumulatorSeconds += clampedReal * this.timeScale;

    let steps = 0;
    while (
      this.accumulatorSeconds >= this.fixedStepSeconds &&
      steps < SimulationClock.MAX_STEPS_PER_FRAME
    ) {
      this.simTimeSeconds += this.fixedStepSeconds;
      onFixedStep(this.fixedStepSeconds);
      this.accumulatorSeconds -= this.fixedStepSeconds;
      steps += 1;
    }

    if (steps >= SimulationClock.MAX_STEPS_PER_FRAME) {
      // Drop leftover backlog if frame rate cannot keep up at high speed.
      this.accumulatorSeconds = 0;
    }

    return this.accumulatorSeconds / this.fixedStepSeconds;
  }
}
