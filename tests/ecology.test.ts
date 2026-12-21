import { detour } from '../src/fauna/detour';
import { describe, it, expect } from 'vitest';
import {
  activityKey,
  canProtect,
  consumeMeat,
  danger,
  elapse,
  newMemory,
  risk,
} from '../src/fauna/ecology';
import { createEmptyRecord } from '../src/fauna/faunaSimulation';
import { FieldStudy } from '../src/world/fieldStudy';

describe('individual behavior', () => {
  it('repeats a temperament for a seed and individual, never a reused pool slot', () => {
    const a = newMemory('valley', 1);
    expect(a).toEqual(newMemory('valley', 1));
    expect(a.caution).not.toBe(newMemory('valley', 2).caution);
    danger(a, 3, 9);
    const initial = risk(a, 3, 9);
    expect(initial).toBeGreaterThan(risk(a, 44, 9));
    elapse(a, 85, false);
    expect(risk(a, 3, 9)).toBeLessThan(initial);
    elapse(a, 30, true);
    expect(risk(a, 3, 9)).toBe(0);
    expect(a.stress).toBe(0);
  });
  it('only nearby fit adults of the same herd can shield a juvenile', () => {
    const child = { ...createEmptyRecord(1), active: true, ageStage: 'juvenile' as const };
    const adult = {
      ...createEmptyRecord(2),
      active: true,
      ageStage: 'adult' as const,
      health: 1,
      energy: 1,
    };
    expect(canProtect(adult, child)).toBe(true);
    expect(canProtect({ ...adult, x: 18 }, child)).toBe(false);
    expect(canProtect({ ...adult, herdId: 42 }, child)).toBe(false);
    expect(canProtect({ ...adult, health: 0.1 }, child)).toBe(false);
    expect(canProtect({ ...adult, state: 'die' }, child)).toBe(false);
  });
  it('keeps carcass meals finite across multiple scavengers', () => {
    const m = newMemory('valley', 3);
    m.meat = 0.8;
    expect(consumeMeat(m, 0.6)).toBe(0.6);
    expect(consumeMeat(m, 0.8)).toBeCloseTo(0.2);
    expect(consumeMeat(m, 1)).toBe(0);
  });
});

describe('valley interactions', () => {
  it('rejects meals on timeout, requires time on site and depletes real resources', () => {
    const world = new FieldStudy('jurassic');
    try {
      const { fauna, flora } = world;
      const a = fauna.getPool().find((r) => r.active && r.speciesId === 'brachiosaurus')!;
      const plant = flora
        .findEdiblePlantsInRadius(a.x, a.z, 120, 60)
        .find((p) => p.y > world.terrain.getEffectiveWaterLevel() + 0.1 && p.health > 0.3)!;
      Object.assign(a, {
        state: 'graze',
        stateTimer: 0.1,
        hunger: 0.6,
        targetX: plant.x,
        targetZ: plant.z,
        targetPlantId: plant.id,
      });
      const initial = plant.health;
      expect(activityKey(a)).toBe('study.seekFood');
      world.tick();
      expect(a.hunger).toBeGreaterThanOrEqual(0.6);
      expect(plant.health).toBeGreaterThan(initial - 0.01);
      Object.assign(a, {
        state: 'drink',
        stateTimer: 0.1,
        thirst: 0.7,
        targetX: 200,
        targetZ: 200,
      });
      world.tick();
      expect(a.thirst).toBeGreaterThanOrEqual(0.7);
      expect(a.mind.water).toBeNull();
      Object.assign(a, {
        state: 'graze',
        stateTimer: 10,
        x: plant.x,
        z: plant.z,
        y: plant.y,
        targetX: plant.x,
        targetZ: plant.z,
        targetPlantId: plant.id,
      });
      world.tick();
      expect(a.hunger).toBeGreaterThan(0.6);
      expect(activityKey(a)).toBe('faunaState.graze');
      for (let i = 0; i < 12; i++) world.tick();
      expect(a.mind.food?.x).toBe(plant.x);
      expect(plant.health).toBeLessThan(initial);
      expect(a.hunger).toBeLessThan(0.6);
      expect(flora.forageAt(0, 0) + flora.forageAt(0, 0)).toBeCloseTo(1);
      expect(flora.forageAt(0, 0)).toBe(0);
      flora.deposit(0, 0, 0.5);
      world.tick();
      expect(flora.fertilityAt(0, 0)).toBeLessThan(0.5);
      expect(flora.fertilityAt(0, 0)).toBeGreaterThan(flora.fertilityAt(50, 50));
      expect(flora.forageAt(0, 0)).toBeGreaterThan(0);
    } finally {
      world.dispose();
    }
  }, 30000);
});

describe('navigation', () => {
  it('finds a way around an obstructed slope without crossing it', () => {
    const passable = (x: number, z: number) => x !== 5 || Math.abs(z) >= 10;
    const target = { x: 25, z: 0 };
    const path = detour({ x: 0, z: 0 }, target, passable);
    expect(path.some((p) => Math.abs(p.z) >= 10)).toBe(true);
    expect(path.every((p) => passable(p.x, p.z))).toBe(true);
    expect(Math.hypot(path.at(-1)!.x - target.x, path.at(-1)!.z - target.z)).toBeLessThanOrEqual(
      2.5,
    );
    expect(detour({ x: 0, z: 0 }, target, () => false)).toEqual([]);
  });
});
