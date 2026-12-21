import { it, expect } from 'vitest';
import { Population } from '../src/world/population';
it('aggregates species by feeding group and retains only the trailing day', () => {
  const history = new Population([
    { id: 'a', diet: 'herbivore' },
    { id: 'b', diet: 'herbivore' },
    { id: 'c', diet: 'carnivore' },
  ]);
  for (let i = 0; i <= 6000; i += 5) history.record(i, 'rain', { a: 2, b: 4, c: i / 5 });
  expect(history.groups).toEqual(['herbivore', 'carnivore']);
  expect(history.points.length).toBe(121);
  expect(history.points[0].time).toBe(5400);
  expect(history.points.at(-1)).toMatchObject({
    herbivore: 6,
    carnivore: 1200,
    piscivore: 0,
    time: 6000,
    climate: 'rain',
  });
});
