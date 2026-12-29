import { describe, expect, it } from 'vitest';
import { InstancedMesh, PerspectiveCamera, SkinnedMesh, Vector3 } from 'three';
import { getEraConfig } from '../src/data/eras/eraRegistry';
import { QUALITY_PRESETS } from '../src/core/quality';
import { FaunaRenderer } from '../src/fauna/faunaRenderer';
import { createEmptyRecord } from '../src/fauna/faunaSimulation';
import { getAllFaunaSpecies } from '../src/fauna/faunaRegistry';
import { activity } from '../src/v6/locomotion';
import { profiles } from '../src/v6/profiles';

describe('Dinosaur close-ups', () => {
  it('binds each new profile to the correct gait', () => {
    const animals = getAllFaunaSpecies().filter(
      (s) =>
        s.isDinosaur &&
        s.locomotion !== 'semiaquatic' &&
        s.locomotion !== 'aquatic' &&
        s.id !== 'allosaurus',
    );
    expect(Object.keys(profiles).sort()).toEqual(animals.map((s) => s.id).sort());
    for (const s of animals) expect(!!profiles[s.id].arm).toBe(s.locomotion === 'biped');
  });
  it('distinguishes seeking, feeding and resting', () => {
    const a = createEmptyRecord(0);
    a.state = 'drink';
    a.vx = 1;
    expect(activity(a)).toBe('walk');
    a.mind.feeding = 1;
    expect(activity(a)).toBe('drink');
    a.state = 'graze';
    expect(activity(a)).toBe('feed');
    a.state = 'sleep';
    expect(activity(a)).toBe('sleep');
  });
  it('shares skin resources but tracks individual poses, selection and culling', () => {
    const pool = [-4, -2, 0].map((z, i) =>
      Object.assign(createEmptyRecord(i), {
        speciesId: 'triceratops',
        active: true,
        vz: 1,
        z,
        stridePhase: i * 0.18,
      }),
    );
    const layer = new FaunaRenderer(
      { getPool: () => pool, getPoolCapacity: () => pool.length },
      getEraConfig('cretaceous'),
      QUALITY_PRESETS.low,
    );
    const camera = new PerspectiveCamera(45, 1, 0.1, 500);
    camera.position.set(0, 2, 12);
    const visible = () =>
      layer.group.children.filter((o): o is SkinnedMesh => o instanceof SkinnedMesh && o.visible);
    const distant = layer.group.getObjectByName('fauna-triceratops-body') as InstancedMesh;
    layer.update(0, 0, camera, null);
    const [a, b] = visible();
    expect(visible()).toHaveLength(2);
    expect(distant.count).toBe(1);
    expect(a.geometry).toBe(b.geometry);
    expect(a.material).toBe(b.material);
    expect(a.skeleton).not.toBe(b.skeleton);
    expect(a.skeleton.getBoneByName('back1Foot')!.position.x).not.toBe(
      b.skeleton.getBoneByName('back1Foot')!.position.x,
    );
    expect(a.position.z).toBe(0);
    expect(new Vector3(1, 0, 0).applyQuaternion(a.quaternion).z).toBeCloseTo(1);
    camera.position.z = 150;
    layer.update(1, 0.016, camera, 0);
    expect(visible().map((o) => o.position.z)).toEqual([-4]);
    expect(distant.count).toBe(2);
    pool[0].active = false;
    layer.update(2, 0.016, camera, null);
    expect(visible()).toHaveLength(0);
    expect(layer.getVisibleCount()).toBe(2);
    layer.dispose();
    expect(layer.group.children).toHaveLength(0);
  });
});
