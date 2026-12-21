import { describe, expect, it } from 'vitest';
import { createEmptyRecord } from '../src/fauna/faunaSimulation';
import { FaunaFrames } from '../src/fauna/frames';
import { GaitBlend, contactFraction } from '../src/fauna/gait';

describe('rendering between fixed fauna ticks', () => {
  it('follows the shortest turn and advances through both cycle boundaries', () => {
    const frames = new FaunaFrames();
    const animal = Object.assign(createEmptyRecord(0), {
      active: true,
      x: 10,
      heading: Math.PI - 0.1,
      stridePhase: 0.97,
      animPhase: 200 * Math.PI - 0.1,
    });
    frames.capture([animal]);
    Object.assign(animal, {
      x: 12,
      heading: -Math.PI + 0.1,
      stridePhase: 0.05,
      animPhase: 0.3,
    });
    const [view] = frames.sample([animal], 0.5);
    expect(view.x).toBe(11);
    expect(view.heading).toBeCloseTo(Math.PI);
    expect(view.stridePhase).toBeCloseTo(0.01);
    expect(view.animPhase).toBeCloseTo(0.1);
    expect(frames.sample([animal], 0.75)[0].x).toBe(11.5);
    expect(animal.x).toBe(12);
    expect(animal.stridePhase).toBe(0.05);
  });

  it('shows new animals at their own positions, including when a slot is reused', () => {
    const frames = new FaunaFrames();
    const a = createEmptyRecord(0);
    a.active = true;
    a.x = 75;
    expect(frames.sample([a], 0)[0].x).toBe(75);
    frames.capture([a]);
    a.mind.serial++;
    a.x = -125;
    expect(frames.sample([a], 0.4)[0].x).toBe(-125);
    a.active = false;
    frames.capture([a]);
    a.active = true;
    a.x = 1;
    expect(frames.sample([a], 0.2)[0].x).toBe(1);
  });
});

describe('gait transitions', () => {
  it('eases into a run consistently at different refresh rates and holds on pause', () => {
    const simulate = (fps: number) => {
      const gait = new GaitBlend();
      for (let i = 0; i < fps / 10; i++) gait.update(4, 2, true, 1 / fps);
      return gait;
    };
    const a = simulate(30),
      b = simulate(120);
    expect(a.run).toBeCloseTo(b.run, 9);
    expect(a.weight).toBeCloseTo(b.weight, 9);
    expect(a.duty(false)).toBeLessThan(contactFraction(false, false));
    expect(a.duty(false)).toBeGreaterThan(contactFraction(false, true));
    a.update(0, 2, false, 0);
    expect(a.weight).toBeCloseTo(b.weight, 9);
    a.update(0, 2, false, 0.4);
    expect(a.lift(0.84, a.duty(false))).toBeLessThan(0.01);
  });

  it('keeps opposing legs half a stride apart and feet down through stance', () => {
    const gait = new GaitBlend();
    for (let i = 0; i < 20; i++) {
      gait.update(5, 2, true, 1 / 60);
      for (const biped of [false, true]) {
        const duty = gait.duty(biped);
        const left = gait.phase(0.45, biped, true, 0);
        const right = gait.phase(0.45, biped, !biped, 1);
        expect(Math.abs(left - right)).toBeCloseTo(0.5);
        expect(gait.lift(duty * 0.75, duty)).toBe(0);
      }
    }
  });
});
