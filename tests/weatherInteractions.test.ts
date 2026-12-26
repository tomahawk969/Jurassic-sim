import { it, expect } from 'vitest';
import { Color, Vector2, Vector3 } from 'three';
import { mistStrength, Understory } from '../src/world/understory';
import { Wakes } from '../src/world/wakes';
import { createEmptyRecord } from '../src/fauna/faunaSimulation';
import type { PlantRecord } from '../src/data/types';

it('retains a humid layer after rain, thins it in wind and clears in dry midday light', () => {
  const after = mistStrength(0.8, 0.16, 0.7, 0, 0.1);
  expect(after).toBeGreaterThan(mistStrength(0.8, 0.16, 0.7, 0.85, 0.1));
  expect(after).toBeGreaterThan(mistStrength(0.8, 0.16, 0.7, 0, 2));
  expect(mistStrength(0.8, 1, 0, 0, 0.1)).toBeLessThan(0.01);
});
it('limits visible mist instances by quality and hides them in dry air', () => {
  const fog = new Understory();
  const plants = Array.from(
    { length: 100 },
    (_, i) =>
      ({
        x: i % 31,
        y: 0,
        z: i % 15,
        active: true,
        heightScale: 12,
        stage: 'mature',
      }) as PlantRecord,
  );
  const camera = new Vector3();
  fog.update(0, camera, 'low', plants, 0.4, new Color(), new Vector2());
  expect(fog.mesh.count).toBe(12);
  fog.update(1, camera, 'high', plants, 0.5, new Color(), new Vector2());
  expect(fog.mesh.count).toBe(54);
  fog.update(2, camera, 'medium', plants, 0, new Color(), new Vector2());
  expect(fog.mesh.visible).toBe(false);
  fog.dispose();
});
it('emits at the waterline, never on dry ground, and clears old wavefronts', () => {
  const wakes = new Wakes(),
    animal = createEmptyRecord(1);
  Object.assign(animal, { active: true, x: 2, y: 2, z: 0, heading: 0, state: 'drink', scale: 1 });
  animal.mind.feeding = 1;
  wakes.update(0, 0, [animal], () => 1);
  expect(wakes.count).toBe(0);
  wakes.update(2, 0, [animal], (_, z) => 1 - z);
  expect(wakes.rings[0].y).toBeGreaterThanOrEqual(1);
  expect(wakes.rings[0].y).toBeLessThan(1.33);
  wakes.update(2.1, 0, [animal], () => -1);
  expect(wakes.rings[1].w).toBe(0);
  wakes.update(5, 0, [], () => 0);
  expect(wakes.count).toBe(0);
});
it('bounds concurrent wakes and drops stale events on reset', () => {
  const wakes = new Wakes();
  const herd = Array.from({ length: 20 }, (_, i) => {
    const a = createEmptyRecord(i);
    a.active = true;
    a.y = -0.2;
    a.vx = 1;
    a.scale = 1;
    a.mind.serial = i;
    return a;
  });
  wakes.update(12, 0, herd, () => -0.2);
  expect(wakes.rings.filter((r) => r.w > 0)).toHaveLength(6);
  wakes.update(0, 0, [], () => 0);
  expect(wakes.count).toBe(0);
});
