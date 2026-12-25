import { describe, expect, it } from 'vitest';
import { SeededRandom } from '../src/core/seededRandom';
import { SimulationClock } from '../src/core/time';

describe('SeededRandom', () => {
  it('gives the same sequence for the same seed', () => {
    const a = new SeededRandom('valley-1');
    const b = new SeededRandom('valley-1');
    const first = Array.from({ length: 50 }, () => a.next());
    const second = Array.from({ length: 50 }, () => b.next());
    expect(first).toEqual(second);
  });

  it('gives different sequences for different seeds', () => {
    const a = new SeededRandom('valley-1');
    const b = new SeededRandom('valley-2');
    expect(a.next()).not.toBe(b.next());
  });

  it('stays inside [0, 1)', () => {
    const random = new SeededRandom(42);
    for (let i = 0; i < 1000; i += 1) {
      const value = random.next();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('fork() is deterministic and independent of the parent', () => {
    const a = new SeededRandom('seed').fork('flora');
    const b = new SeededRandom('seed').fork('flora');
    const other = new SeededRandom('seed').fork('fauna');
    expect(a.next()).toBe(b.next());
    expect(new SeededRandom('seed').fork('flora').next()).not.toBe(
      other.next(),
    );
  });
});

describe('SimulationClock', () => {
  it('runs fixed steps at real time speed (1x stays exact 1/30s)', () => {
    const clock = new SimulationClock(1 / 30);
    expect(clock.getEffectiveStepSeconds()).toBeCloseTo(1 / 30, 8);
    const dts: number[] = [];
    const lastFlags: boolean[] = [];
    const alpha = clock.advance(0.1, (dt, isLastStep) => {
      dts.push(dt);
      lastFlags.push(isLastStep);
    });
    expect(dts.length).toBe(3);
    for (const dt of dts) {
      expect(dt).toBeCloseTo(1 / 30, 8);
    }
    expect(lastFlags).toEqual([false, false, true]);
    expect(clock.getSimTime()).toBeCloseTo(0.1, 5);
    expect(alpha).toBeGreaterThanOrEqual(0);
    expect(alpha).toBeLessThanOrEqual(1);
  });

  it('does not advance while paused', () => {
    const clock = new SimulationClock(1 / 30);
    clock.setPaused(true);
    let steps = 0;
    const alpha = clock.advance(0.1, () => {
      steps += 1;
    });
    expect(steps).toBe(0);
    expect(clock.getSimTime()).toBe(0);
    expect(alpha).toBe(0);
  });

  it('uses adaptive 0.1s steps at 10x with exact isLastStep flag', () => {
    const clock = new SimulationClock(1 / 30);
    clock.setTimeScale(10);
    expect(clock.getEffectiveStepSeconds()).toBeCloseTo(0.1, 8);

    const dts: number[] = [];
    const lastFlags: boolean[] = [];
    const alpha = clock.advance(0.055, (dt, isLastStep) => {
      dts.push(dt);
      lastFlags.push(isLastStep);
    });
    // 0.055s * 10x = 0.55s -> five 0.1s steps + 0.05s remainder (alpha = 0.5)
    expect(dts.length).toBe(5);
    for (const dt of dts) {
      expect(dt).toBeCloseTo(0.1, 8);
    }
    expect(lastFlags).toEqual([false, false, false, false, true]);
    expect(clock.getSimTime()).toBeCloseTo(0.5, 6);
    expect(alpha).toBeCloseTo(0.5, 5);
  });

  it('runs faster at 100x using adaptive 0.25s steps capped at 16 steps/frame (4.0s)', () => {
    const clock = new SimulationClock(1 / 30);
    clock.setTimeScale(100);
    expect(clock.getEffectiveStepSeconds()).toBeCloseTo(0.25, 8);

    const dts: number[] = [];
    const lastFlags: boolean[] = [];
    const alpha = clock.advance(0.1, (dt, isLastStep) => {
      dts.push(dt);
      lastFlags.push(isLastStep);
    });
    // 0.1 s real at 100x = 10 s backlog; adaptive 0.25 s step capped at 16 steps = 4.0 sim s/frame.
    expect(dts.length).toBe(16);
    for (const dt of dts) {
      expect(dt).toBeCloseTo(0.25, 8);
    }
    expect(lastFlags.slice(0, 15).every((v) => v === false)).toBe(true);
    expect(lastFlags[15]).toBe(true);
    expect(clock.getSimTime()).toBeCloseTo(4.0, 6);
    expect(alpha).toBe(0);
  });

  it('keeps alpha clamped in [0, 1] across speed switches, pauses, and non-finite deltas', () => {
    const clock = new SimulationClock(1 / 30);
    clock.setTimeScale(100);
    // Accumulate 0.2s (< 0.25s step) so accumulator holds 0.2s without stepping.
    const alpha100 = clock.advance(0.002, () => {
      throw new Error('should not step before reaching 0.25s');
    });
    expect(alpha100).toBeCloseTo(0.8, 5);

    // Switching down to 1x while paused leaves accumulator (0.2s) > 1/30s step: alpha must clamp to 1.
    clock.setTimeScale(1);
    clock.setPaused(true);
    expect(clock.getEffectiveStepSeconds()).toBeCloseTo(1 / 30, 8);
    expect(clock.advance(0.016, () => {})).toBe(1);

    // Non-finite and negative deltas must not advance time or produce invalid alpha.
    clock.setPaused(false);
    const alphaNaN = clock.advance(Number.NaN, () => {});
    const alphaNeg = clock.advance(-1, () => {});
    expect(alphaNaN).toBeGreaterThanOrEqual(0);
    expect(alphaNaN).toBeLessThanOrEqual(1);
    expect(alphaNeg).toBeGreaterThanOrEqual(0);
    expect(alphaNeg).toBeLessThanOrEqual(1);
  });

  it('limits a long stall to 0.1 s of real time', () => {
    const clock = new SimulationClock(1 / 30);
    let steps = 0;
    clock.advance(5, () => {
      steps += 1;
    });
    expect(steps).toBe(3);
  });

  it('rejects a non-positive step size', () => {
    expect(() => new SimulationClock(0)).toThrow();
  });
});
