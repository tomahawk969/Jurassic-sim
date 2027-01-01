import { describe, expect, it } from 'vitest';
import { getAllFaunaSpecies, getFaunaSpecies } from '../src/fauna/faunaRegistry';
import { createEmptyRecord } from '../src/fauna/faunaSimulation';
import { FaunaFrames } from '../src/fauna/frames';
import { Maneuver, strokeEffort, strokeRate } from '../src/fauna/maneuver';
import { steerLand, strideCycles, travelSpeed, wrapAngle } from '../src/fauna/steering';
import { activity, poseSpecies } from '../src/v6/locomotion';
import { Motion } from '../src/v6/motion';
import { dinosaur } from '../src/v6/species';

const walkers = getAllFaunaSpecies().filter(s =>
  ['biped', 'quadruped', 'semiaquatic'].includes(s.locomotion));

describe('turning in place', () => {
  it('preserves whole strides of fast runners between ticks', () => {
    const frames = new FaunaFrames();
    const a = Object.assign(createEmptyRecord(0), { active: true, stridePhase: 0.3 });
    frames.capture([a]);
    a.completedStrides += 3;
    a.stridePhase = 0.5;
    expect(frames.sample([a], 0.25)[0].stridePhase).toBeCloseTo(0.1);
    expect(frames.sample([a], 0.5)[0].stridePhase).toBeCloseTo(0.9);
    expect(frames.sample([a], 1)[0].stridePhase).toBeCloseTo(0.5);
    a.mind.serial++;
    expect(frames.sample([a], 0.5)[0].stridePhase).toBe(0.5);
  });

  it('retains straight strides and removes ground contacts as buoyancy rises', () => {
    expect(strideCycles(0.42, 0, true, 0)).toBe(0.42);
    expect(strideCycles(0, Math.PI, false, 0)).toBeGreaterThan(strideCycles(0, Math.PI, true, 0));
    expect(strideCycles(0, 1, true, 0.5)).toBeCloseTo(strideCycles(0, 1, true, 0) / 2);
    expect(strideCycles(0, 1, true, 1)).toBe(0);
  });

  it('leads with the gaze, then the chest, then the tail, without flipping at ±π', () => {
    const spec = getFaunaSpecies('allosaurus')!;
    const a = createEmptyRecord(0);
    const path = new Maneuver(spec, a, 0);
    for (let i = 0; i < 12; i++) {
      steerLand(a, spec, i % 2 ? -3.14 : 3.14, 1 / 60);
      path.advance(spec, a, 0, 1 / 60);
    }
    expect(a.lookTurn).toBeGreaterThan(path.neck);
    expect(path.neck).toBeGreaterThan(path.chest);
    expect(path.chest).toBeGreaterThan(path.trail[0]);
    expect(path.trail[0]).toBeGreaterThan(path.trail[5]);
    expect(path.trail[5]).toBeGreaterThan(0);
    for (let i = 0; i < 60; i++) steerLand(a, spec, Math.PI, 0.1);
    expect(Math.abs(wrapAngle(a.heading - Math.PI))).toBeLessThan(0.001);
  });

  it.each(walkers)('repositions $id feet and holds the same skeleton when paused', (spec) => {
    const a = createEmptyRecord(0);
    const rig = dinosaur(spec);
    const motion = new Motion('watch');
    const biped = spec.locomotion === 'biped' || spec.id === 'spinosaurus';
    try {
      a.turnRate = spec.turnSpeedRadps * 0.8;
      a.lookTurn = 1;
      expect(activity(a, spec)).toBe('walk');
      motion.step(1, 'walk', spec, a);
      expect(motion.maneuver!.strideScale).toBeLessThan(0.001);
      const foot = rig.nodes[spec.id === 'allosaurus' ? 'foot1' : biped ? 'back1Foot' : 'front1Foot'] ??
        rig.nodes.front1;
      const angles = [];
      for (const phase of [0.08, 0.26, 0.52, 0.89]) {
        motion.stride = phase;
        poseSpecies(spec, rig, motion, a, 0);
        angles.push(foot.rotation.y);
        if (!biped && motion.contacts.length === 4) {
          expect(motion.contacts[2].z).toBeLessThan(0);
          expect(motion.contacts[3].z).toBeGreaterThan(0);
        }
      }
      expect(Math.max(...angles) - Math.min(...angles)).toBeGreaterThan(0.1);
      expect(rig.rig.boneMatrices!.every(Number.isFinite)).toBe(true);
      const before = rig.rig.boneMatrices!.slice();
      motion.step(0, 'walk', spec, a);
      poseSpecies(spec, rig, motion, a, 0);
      expect(rig.rig.boneMatrices).toEqual(before);
    } finally {
      rig.geometry.dispose();
      rig.rig.dispose();
    }
  });
});

describe('momentum and swimming', () => {
  it('eases acceleration consistently at 30 and 120 Hz and carries speed on water', () => {
    const s = getFaunaSpecies('spinosaurus')!;
    const run = (hz: number) => {
      let speed = 0;
      for (let i = 0; i < hz / 2; i++) speed = travelSpeed(s, speed, 3, 1, 1 / hz);
      return speed;
    };
    expect(run(30)).toBeCloseTo(run(120), 10);
    const fromRest = travelSpeed(s, 0, s.runSpeedMps, 0, 0.1);
    expect(fromRest).toBeGreaterThan(0);
    expect(fromRest).toBeLessThan(0.35);
    let speed = 0;
    for (let i = 0; i < 120; i++) speed = travelSpeed(s, speed, 3, 1, 1 / 60);
    expect(speed).toBeCloseTo(travelSpeed(s, 0, 3, 1, 2), 9);
    expect(travelSpeed(s, 2, 0, 1, 0.1)).toBeGreaterThan(travelSpeed(s, 2, 0, 0, 0.1));
    expect(travelSpeed(s, 2, 0, 1, 0)).toBe(2);
  });

  it('preserves stroke phase across changes in effort and scales cadence with body size', () => {
    const large = getFaunaSpecies('deinosuchus')!;
    const small = getFaunaSpecies('goniopholis')!;
    expect(strokeRate(large, 1)).toBeLessThan(strokeRate(small, 1));
    expect(strokeEffort(large, 0, 0.85)).toBeGreaterThan(strokeEffort(large, 0, 0));
    const run = (hz: number) => {
      const a = createEmptyRecord(0);
      const path = new Maneuver(large, a, 67);
      for (let i = 0; i < hz; i++) {
        const before = path.phase;
        a.vz = i < hz / 2 ? large.runSpeedMps : 0;
        path.advance(large, a, 1, 1 / hz);
        expect(path.phase).toBeGreaterThan(before);
        expect(path.phase - before).toBeLessThan(5 / hz);
      }
      const before = path.phase;
      path.advance(large, a, 1, 0);
      expect(path.phase).toBe(before);
      return path;
    };
    const slow = run(30), fast = run(120);
    expect(slow.phase).toBeCloseTo(fast.phase, 8);
    expect(slow.effort).toBeLessThan(0.25);
  });
});
