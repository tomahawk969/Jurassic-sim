import { describe, expect, it } from 'vitest';
import { steer, cornerSpeed, wrapAngle, settle } from '../src/fauna/steering';
import { createEmptyRecord } from '../src/fauna/faunaSimulation';
import { getAllFaunaSpecies } from '../src/fauna/faunaRegistry';
import { dinosaur } from '../src/v6/species';
import { Motion } from '../src/v6/motion';
import { poseSpecies } from '../src/v6/locomotion';

describe('Continuous turns', () => {
  it('ignores a first frame timestamp that predates model initialization', () => {
    const animal = createEmptyRecord(0);
    steer(animal, Math.PI, 1.75, -2);
    expect(animal.heading).toBe(0);
    expect(animal.turnRate).toBe(0);
    expect(Math.abs(wrapAngle(1e20))).toBeLessThanOrEqual(Math.PI);
  });
  it('anticipates, eases out, and agrees across time steps', () => {
    const angles = [4, 30, 60, 120].map((fps) => {
      const a = createEmptyRecord(0);
      steer(a, 1.3, 1.75, 1 / fps);
      expect(a.lookTurn).toBeGreaterThan(a.tailTurn);
      for (let i = 1; i < fps; i++) steer(a, 1.3, 1.75, 1 / fps);
      const angle = a.heading;
      steer(a, 1.3, 1.75, 1);
      expect(a.heading).toBeCloseTo(1.3, 3);
      expect(Math.abs(a.turnRate)).toBeLessThan(0.01);
      return angle;
    });
    expect(Math.max(...angles) - Math.min(...angles)).toBeLessThan(0.01);
    expect(cornerSpeed(0)).toBe(1);
    expect(cornerSpeed(Math.PI)).toBeGreaterThan(0);
  });
  it('holds a U-turn through target jitter and takes the short path across ±π', () => {
    const a = createEmptyRecord(0);
    for (let i = 0; i < 22; i++) {
      steer(a, (i % 2 ? -1 : 1) * 3.12, 1.75, 1 / 60);
      expect(a.turnRate).toBeGreaterThan(0);
    }
    settle(a, 2);
    a.heading = 3.1;
    steer(a, -3.1, 1.75, 0.2);
    expect(wrapAngle(a.heading - 3.1)).toBeGreaterThan(0);
    expect(Math.abs(a.tailTurn)).toBeLessThan(0.1);
  });
  it('bends the neck and trailing tail without accumulating transforms or changing foot height', () => {
    for (const spec of getAllFaunaSpecies().filter((s) => s.isDinosaur)) {
      const model = dinosaur(spec),
        motion = new Motion();
      poseSpecies(spec, model, motion);
      const base = motion.contacts.map((p) => p.y);
      const yaw = model.nodes.neck.rotation.y,
        tail = model.nodes.tail6.rotation.y;
      const bend = { turnRate: 1, lookTurn: 1, tailTurn: 1 };
      poseSpecies(spec, model, motion, bend);
      expect(model.nodes.neck.rotation.y).toBeGreaterThan(yaw);
      expect(model.nodes.tail6.rotation.y).toBeLessThan(tail);
      const rot = model.nodes.chest.rotation.y;
      poseSpecies(spec, model, motion, bend);
      expect(model.nodes.chest.rotation.y).toBe(rot);
      expect(motion.contacts.map((p) => p.y)).toEqual(base);
    }
  });
});
