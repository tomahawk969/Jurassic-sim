import { describe, expect, it } from 'vitest';
import { getAllFaunaSpecies } from '../src/fauna/faunaRegistry';
import { createEmptyRecord } from '../src/fauna/faunaSimulation';
import { immersion, steerShore, swimDepth, wrapAngle } from '../src/fauna/steering';
import { Motion } from '../src/v6/motion';
import { poseSpecies } from '../src/v6/locomotion';
import { dinosaur } from '../src/v6/species';

const species = getAllFaunaSpecies().filter(s => s.locomotion === 'semiaquatic');

describe.each(species)('$id shoreline turns', spec => {
  it('blends continuously across the waterline and limits yaw at every depth', () => {
    const a = createEmptyRecord(0);
    let last = 0;
    for (let i = 0; i <= 100; i++) {
      const depth = swimDepth(spec, i / 100);
      const swim = immersion(spec, depth);
      expect(swim).toBeGreaterThanOrEqual(last);
      expect(swim - last).toBeLessThan(0.016);
      const heading = a.heading;
      const scale = steerShore(a, spec, i < 50 ? 1.6 : -1.6, swim, 1 / 60);
      expect(Math.abs(wrapAngle(a.heading - heading))).toBeLessThan(spec.turnSpeedRadps / 60);
      expect(Math.abs(a.bank)).toBeLessThan(0.2);
      expect(scale).toBeGreaterThanOrEqual(0.15);
      last = swim;
    }
    expect(last).toBeCloseTo(1);
  });

  it('holds a U-turn through target jitter and lets the tail follow on exit', () => {
    const a = createEmptyRecord(0);
    steerShore(a, spec, Math.PI - 0.01, 1, 0.25);
    expect(a.lookTurn).toBeGreaterThan(a.tailTurn);
    steerShore(a, spec, -Math.PI + 0.01, 1, 0.25);
    expect(a.turnRate).toBeGreaterThan(0);
    for (let i = 0; i < 36; i++) steerShore(a, spec, Math.PI, 1, 0.25);
    expect(Math.abs(wrapAngle(a.heading - Math.PI))).toBeLessThan(0.005);
    expect(Math.abs(a.tailTurn)).toBeLessThan(0.01);
  });

  it('bends the tail opposite the gaze without accumulating bone rotations', () => {
    const rig = dinosaur(spec);
    const motion = new Motion('walk');
    const a = createEmptyRecord(0);
    const angles = () => ['head', 'chest', 'tail1', 'tail6'].map(k => rig.nodes[k].rotation.y);
    try {
      steerShore(a, spec, 1.5, 1, 0.4);
      poseSpecies(spec, rig, motion, undefined, 1);
      const straight = angles();
      poseSpecies(spec, rig, motion, a, 1);
      const bend = angles();
      expect(bend[0]).toBeGreaterThan(straight[0]);
      if (spec.id === 'proganochelys') expect(bend[1]).toBe(straight[1]);
      else expect(bend[1]).toBeGreaterThan(straight[1]);
      expect(bend[2]).toBeLessThan(straight[2]);
      expect(bend[3]).toBeLessThan(straight[3]);
      poseSpecies(spec, rig, motion, a, 1);
      expect(angles()).toEqual(bend);
      expect(rig.rig.boneMatrices!.every(Number.isFinite)).toBe(true);
    } finally {
      rig.rig.dispose();
      rig.geometry.dispose();
    }
  });
});
