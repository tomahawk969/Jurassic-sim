import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { Motion, activities, slope, skeleton } from '../src/v6/motion';

describe('Allosaurus prototype', () => {
  it('keeps the ankle chain on its targets through gait and posture changes', () => {
    const model = skeleton(),
      motion = new Motion();
    const pos = new Vector3();
    for (const action of activities) {
      for (let frame = 0; frame < 120; frame++) {
        motion.step(1 / 60, action);
        motion.pose(model, slope);
        for (const [k, s] of [-1, 1].entries()) {
          const p = model.nodes['foot' + s].getWorldPosition(pos);
          expect(p.distanceTo(motion.contacts[k])).toBeLessThan(1e-5);
        }
      }
    }
  });
  it('holds its pose on pause and closes the eyes at rest', () => {
    const model = skeleton(),
      motion = new Motion('sleep');
    motion.pose(model);
    const frame = Array.from(model.rig.boneMatrices!);
    motion.step(0, 'run');
    motion.pose(model);
    expect(Array.from(model.rig.boneMatrices!)).toEqual(frame);
    expect(model.nodes.eye1.scale.y).toBeLessThan(0.02);
    expect(model.nodes.jaw.rotation.z).toBeCloseTo(0);
  });
  it('keeps the supporting toe planted as the treadmill moves', () => {
    const model = skeleton();
    for (const action of ['walk', 'run'] as const) {
      const motion = new Motion(action);
      const stride = action === 'walk' ? 2.45 : 2.96;
      for (let i = 0; i < 50; i++) {
        motion.stride = i / 100;
        motion.pose(model);
        const p = model.nodes['foot-1'].getWorldPosition(new Vector3());
        expect(p.y).toBeCloseTo(0.105, 5);
        expect(p.x + motion.stride * stride).toBeCloseTo(
          -0.1 + stride * (action === 'walk' ? 0.31 : 0.25),
          5,
        );
      }
    }
  });
});
