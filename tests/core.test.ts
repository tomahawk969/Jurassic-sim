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
  it('runs fixed steps at real time speed', () => {
    const clock = new SimulationClock(1 / 30);
    let steps = 0;
    clock.advance(0.1, () => {
      steps += 1;
    });
    expect(steps).toBe(3);
    expect(clock.getSimTime()).toBeCloseTo(0.1, 5);
  });

  it('does not advance while paused', () => {
    const clock = new SimulationClock(1 / 30);
    clock.setPaused(true);
    let steps = 0;
    clock.advance(0.1, () => {
      steps += 1;
    });
    expect(steps).toBe(0);
    expect(clock.getSimTime()).toBe(0);
  });

  it('runs faster at 100x but caps steps per frame', () => {
    const clock = new SimulationClock(1 / 30);
    clock.setTimeScale(100);
    let steps = 0;
    clock.advance(0.1, () => {
      steps += 1;
    });
    // 0.1 s of real time at 100x would be 300 steps; the cap is 120.
    expect(steps).toBe(120);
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
