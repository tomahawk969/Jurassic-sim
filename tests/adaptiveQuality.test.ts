import { describe, expect, it } from 'vitest';
import { AdaptiveQuality, lowerQuality } from '../src/core/adaptiveQuality';

/** Feeds `seconds` of frames at the given frame time and returns any result. */
function run(
  adaptive: AdaptiveQuality,
  seconds: number,
  frameSeconds: number,
  level: 'high' | 'medium' | 'low' = 'high',
  active = true,
) {
  const results: Array<ReturnType<AdaptiveQuality['update']>> = [];
  const frames = Math.round(seconds / frameSeconds);
  for (let i = 0; i < frames; i += 1) {
    results.push(adaptive.update(frameSeconds, level, active));
  }
  return results.filter((r) => r !== null);
}

describe('lowerQuality', () => {
  it('steps down one level and stops at low', () => {
    expect(lowerQuality('high')).toBe('medium');
    expect(lowerQuality('medium')).toBe('low');
    expect(lowerQuality('low')).toBeNull();
  });
});

describe('AdaptiveQuality', () => {
  it('does nothing while the frame rate is healthy', () => {
    const adaptive = new AdaptiveQuality();
    expect(run(adaptive, 30, 1 / 60)).toEqual([]);
  });

  it('ignores the warm-up period', () => {
    const adaptive = new AdaptiveQuality();
    expect(run(adaptive, 3.5, 1 / 10)).toEqual([]);
  });

  it('lowers quality after a sustained low frame rate', () => {
    const adaptive = new AdaptiveQuality();
    const changes = run(adaptive, 10, 1 / 15);
    expect(changes[0]).toBe('medium');
  });

  it('waits for the cooldown before lowering again', () => {
    const adaptive = new AdaptiveQuality();
    expect(run(adaptive, 10, 1 / 15, 'high')[0]).toBe('medium');
    // Right after a change: warm-up plus cooldown, so nothing for a while.
    expect(run(adaptive, 8, 1 / 15, 'medium')).toEqual([]);
    expect(run(adaptive, 10, 1 / 15, 'medium')[0]).toBe('low');
  });

  it('never goes below low', () => {
    const adaptive = new AdaptiveQuality();
    expect(run(adaptive, 30, 1 / 10, 'low')).toEqual([]);
  });

  it('treats very long frames as stalls, not load', () => {
    const adaptive = new AdaptiveQuality();
    run(adaptive, 5, 1 / 60);
    for (let i = 0; i < 20; i += 1) {
      expect(adaptive.update(1.2, 'high')).toBeNull();
    }
  });

  it('pauses measuring while inactive (for example at 100x speed)', () => {
    const adaptive = new AdaptiveQuality();
    expect(run(adaptive, 30, 1 / 10, 'high', false)).toEqual([]);
  });

  it('stops after disable()', () => {
    const adaptive = new AdaptiveQuality();
    adaptive.disable();
    expect(run(adaptive, 30, 1 / 10)).toEqual([]);
    expect(adaptive.isEnabled()).toBe(false);
  });

  it('starts a new warm-up after reset()', () => {
    const adaptive = new AdaptiveQuality();
    run(adaptive, 5, 1 / 60);
    adaptive.reset();
    expect(run(adaptive, 3.5, 1 / 10)).toEqual([]);
  });

  it('ignores invalid frame times', () => {
    const adaptive = new AdaptiveQuality();
    expect(adaptive.update(Number.NaN, 'high')).toBeNull();
    expect(adaptive.update(-1, 'high')).toBeNull();
    expect(adaptive.update(0, 'high')).toBeNull();
  });
});

describe('AdaptiveQuality context loss', () => {
  it('does not lower quality after a single loss', () => {
    const adaptive = new AdaptiveQuality();
    expect(adaptive.registerContextLoss(100, 'high')).toBeNull();
  });

  it('lowers quality after two losses within a minute', () => {
    const adaptive = new AdaptiveQuality();
    adaptive.registerContextLoss(100, 'high');
    expect(adaptive.registerContextLoss(130, 'high')).toBe('medium');
  });

  it('forgets losses older than the window', () => {
    const adaptive = new AdaptiveQuality();
    adaptive.registerContextLoss(100, 'high');
    expect(adaptive.registerContextLoss(200, 'high')).toBeNull();
  });

  it('does nothing when disabled or already at low', () => {
    const disabled = new AdaptiveQuality();
    disabled.disable();
    disabled.registerContextLoss(1, 'high');
    expect(disabled.registerContextLoss(2, 'high')).toBeNull();

    const atLow = new AdaptiveQuality();
    atLow.registerContextLoss(1, 'low');
    expect(atLow.registerContextLoss(2, 'low')).toBeNull();
  });
});
