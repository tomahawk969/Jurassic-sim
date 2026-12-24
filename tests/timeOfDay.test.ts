import { describe, expect, it } from 'vitest';
import { SimulationClock } from '../src/core/time';

describe('SimulationClock time-of-day controls', () => {
  it('sets day progress immediately without modifying monotonic simTime', () => {
    const clock = new SimulationClock(1 / 30, SimulationClock.FOREST_START);
    clock.advance(0.1, () => {});
    const simBefore = clock.getSimTime();
    expect(simBefore).toBeGreaterThan(0);

    clock.setDayProgress(0.625);
    expect(clock.getDayProgress()).toBeCloseTo(0.625, 10);
    expect(clock.getSimTime()).toBe(simBefore);

    clock.advance(0.1, () => {});
    const simAfter = clock.getSimTime();
    expect(simAfter).toBeGreaterThan(simBefore);
    expect(clock.getDayProgress()).toBeGreaterThan(0.625);
    expect(clock.getDayProgress()).toBeCloseTo(
      0.625 + (simAfter - simBefore) / SimulationClock.DAY_DURATION_SECONDS,
      10,
    );
  });

  it('jumps to canonical day phases while keeping simTime monotonic', () => {
    const clock = new SimulationClock(1 / 30, 0.3);
    clock.advance(0.05, () => {});
    const simBefore = clock.getSimTime();

    clock.jumpToDayPhase('night');
    expect(clock.getDayProgress()).toBeCloseTo(0.0, 10);
    expect(clock.getSimTime()).toBe(simBefore);

    clock.jumpToDayPhase('dawn');
    expect(clock.getDayProgress()).toBeCloseTo(0.25, 10);
    expect(clock.getSimTime()).toBe(simBefore);

    clock.jumpToDayPhase('day');
    expect(clock.getDayProgress()).toBeCloseTo(0.5, 10);
    expect(clock.getSimTime()).toBe(simBefore);

    clock.jumpToDayPhase('dusk');
    expect(clock.getDayProgress()).toBeCloseTo(0.75, 10);
    expect(clock.getSimTime()).toBe(simBefore);

    clock.advance(0.05, () => {});
    expect(clock.getSimTime()).toBeGreaterThan(simBefore);
  });

  it('wraps out-of-range progress values into [0, 1)', () => {
    const clock = new SimulationClock(1 / 30, 0.25);

    clock.setDayProgress(1.2);
    expect(clock.getDayProgress()).toBeCloseTo(0.2, 10);

    clock.setDayProgress(-0.25);
    expect(clock.getDayProgress()).toBeCloseTo(0.75, 10);

    clock.setDayProgress(1.0);
    expect(clock.getDayProgress()).toBe(0);

    clock.setDayProgress(Number.NaN);
    expect(clock.getDayProgress()).toBe(0);

    clock.setDayProgress(Number.POSITIVE_INFINITY);
    expect(clock.getDayProgress()).toBe(0);
  });
});
