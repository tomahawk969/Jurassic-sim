import { describe, expect, it } from 'vitest';
import { createEmptyRecord } from '../src/fauna/faunaSimulation';
import { FaunaFrames } from '../src/fauna/frames';
import { cornerSpeed, settle, steer, wrapAngle } from '../src/fauna/steering';
import { FieldStudy } from '../src/world/fieldStudy';
import { activity } from '../src/v6/locomotion';
import { getFaunaSpecies } from '../src/fauna/faunaRegistry';

describe('animal steering', () => {
  it('leads with the gaze, trails with the tail, and settles while stationary', () => {
    const a = createEmptyRecord(1);
    steer(a, Math.PI / 2, 1.4, 0.1);
    expect(a.lookTurn).toBeGreaterThan(a.turnRate / 1.4);
    expect(a.turnRate / 1.4).toBeGreaterThan(a.tailTurn);
    expect(a.tailTurn).toBeGreaterThan(0);
    const heading = a.heading;
    settle(a, 2);
    expect(a.heading).toBe(heading);
    expect(Math.max(a.turnRate, a.lookTurn, a.tailTurn)).toBeLessThan(0.001);
  });

  it('takes the short arc across pi and keeps a pivot direction under rear-axis jitter', () => {
    const a = createEmptyRecord(0);
    a.heading = Math.PI - 0.06;
    steer(a, -Math.PI + 0.06, 2, 0.25);
    expect(a.turnRate).toBeGreaterThan(0);
    expect(Math.abs(wrapAngle(a.heading + Math.PI - 0.06))).toBeLessThan(0.05);
    a.heading = a.turnRate = 0;
    steer(a, Math.PI - 0.01, 1, 0.1);
    steer(a, -Math.PI + 0.01, 1, 0.1);
    expect(a.turnRate).toBeGreaterThan(0.8);
    expect(a.heading).toBeLessThan(0.2);
    expect(cornerSpeed(Math.PI)).toBeLessThan(cornerSpeed(Math.PI / 2));
    expect(cornerSpeed(0)).toBe(1);
  });

  it('is stable across simulation rates and interpolates all three channels between ticks', () => {
    const a = createEmptyRecord(0), b = createEmptyRecord(0);
    const frames = new FaunaFrames();
    a.active = true;
    frames.capture([a]);
    steer(a, 1.1, 1.8, 0.25);
    for (let i = 0; i < 15; i++) steer(b, 1.1, 1.8, 1 / 60);
    const [view] = frames.sample([a], 0.5);
    for (const field of ['heading', 'lookTurn', 'tailTurn', 'turnRate'] as const) {
      expect(a[field]).toBeCloseTo(b[field], 8);
      expect(view[field]).toBeCloseTo(a[field] / 2, 8);
    }
    a.mind.serial++;
    expect(frames.sample([a], 0.5)[0].tailTurn).toBe(a.tailTurn);
  });

  it('distinguishes stalking from sprinting during the same hunt', () => {
    const a = createEmptyRecord(0);
    const spec = getFaunaSpecies('allosaurus')!;
    a.state = 'hunt';
    a.vx = spec.walkSpeedMps * 1.15;
    expect(activity(a, spec)).toBe('walk');
    a.vx = spec.runSpeedMps;
    expect(activity(a, spec)).toBe('run');
  });

  it('stops on arrival and resumes planning after a short scan', () => {
    const study = new FieldStudy('jurassic');
    try {
      const a = study.fauna.getPool().find(a => a.active && a.speciesId === 'allosaurus')!;
      const { x, z } = a;
      Object.assign(a, {
        state: 'wander', targetX: x, targetZ: z, stateTimer: 10,
        hunger: 0.15, thirst: 0.15, energy: 0.88, vx: 1, vz: 2,
      });
      a.mind.scanning = 0;
      a.mind.intent = 'none';
      study.tick();
      expect([a.x, a.z, a.vx, a.vz]).toEqual([x, z, 0, 0]);
      expect(a.mind.scanning).toBeGreaterThan(0);
      for (let i = 0; i < 8; i++) study.tick();
      expect(a.stateTimer).toBeGreaterThan(0);
    } finally {
      study.dispose();
    }
  });
});

describe('shelter decisions', () => {
  it('stays under cover through a rainstorm and leaves when rain stops', () => {
    const study = new FieldStudy('jurassic');
    try {
      const a = study.fauna.getPool().find(a => a.active && a.speciesId === 'allosaurus')!;
      Object.assign(a, {
        state: 'sleep', stateTimer: 0.1, energy: 0.98, hunger: 0.25, thirst: 0.2,
      });
      a.mind.intent = 'shelter';
      const step = (rainIntensity: number) => study.fauna.step(0.25, {
        dayPhase: 'day', sunlightLevel: 0.45, fogMultiplier: 1, rainIntensity,
        thirstRateMultiplier: 1, shadeSeekingBias: 0, waterLevel: study.terrain.getEffectiveWaterLevel(),
      });
      step(0.95);
      expect(a.state).toBe('sleep');
      expect(a.stateTimer).toBeGreaterThan(0);
      step(0.1);
      expect(a.state).toBe('wander');
    } finally {
      study.dispose();
    }
  });
});

it('keeps the travel pose until an animal reaches its basking spot or roost', () => {
  const animal = createEmptyRecord(0);
  animal.state = 'sleep';
  for (const id of ['pterosaur', 'spinosaurus', 'proganochelys']) {
    const species = getFaunaSpecies(id)!;
    animal.vz = 1;
    expect(activity(animal, species)).toBe('walk');
    animal.vz = 0;
    expect(activity(animal, species)).toBe('sleep');
  }
});
