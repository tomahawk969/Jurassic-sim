import { expect, it } from 'vitest';
import { Group } from 'three';
import { incubation, type Nest } from '../src/fauna/nests';
import { NestRenderer } from '../src/fauna/nestRenderer';

const example: Nest = {
  first: 2,
  second: 3,
  index: 0,
  herd: 0,
  x: 1,
  z: 1,
  y: 1,
  radius: 0.6,
  homeX: 2,
  homeZ: 2,
  attended: true,
  flooded: 0,
  progress: 0,
  duration: 50,
};
it('incubates more slowly without attendance and in rain', () => {
  const warm = { ...example },
    cold = { ...example, attended: false };
  expect(incubation(warm, { waterLevel: 0, rainIntensity: 0 }, 25)).toBe('waiting');
  incubation(cold, { waterLevel: 0, rainIntensity: 1 }, 25);
  expect(cold.progress).toBeLessThan(warm.progress);
  expect(incubation(warm, { waterLevel: 0, rainIntensity: 0 }, 25)).toBe('hatch');
});
it('pauses incubation on flooding and requires sustained high water for egg loss', () => {
  const n = { ...example },
    flood = { waterLevel: 1.1, rainIntensity: 1 };
  expect(incubation(n, flood, 9)).toBe('waiting');
  expect(n.progress).toBe(0);
  incubation(n, { ...flood, waterLevel: 0 }, 1);
  expect(n.flooded).toBe(0);
  expect(incubation(n, flood, 10)).toBe('lost');
});
it('reuses nest meshes and removes them after hatching or disposal', () => {
  const group = new Group(),
    layer = new NestRenderer(group);
  layer.update([example]);
  const nest = group.children[0];
  expect(nest.position.x).toBe(example.x);
  layer.update([]);
  expect(nest.visible).toBe(false);
  layer.update([{ ...example, x: 22 }]);
  expect(nest.position.x).toBe(22);
  expect(group.children).toHaveLength(1);
  layer.dispose();
  expect(group.children).toHaveLength(0);
});
