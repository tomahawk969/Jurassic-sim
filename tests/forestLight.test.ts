import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { SimulationClock } from '../src/core/time';
import type { FaunaRecord } from '../src/data/types';
import { fernSuitability } from '../src/flora/forestFloor';
import { ForestLight, rainFilm } from '../src/world/forestLight';

describe('V4 forest light and habitat', () => {
  it('preserves the clock origin and starts the view after sunrise', () => {
    const clock = new SimulationClock(1 / 30, 0.296);
    expect(clock.getDayProgress()).toBeCloseTo(0.296);
    expect(clock.getSimTime()).toBe(0);
    expect(new SimulationClock().getDayProgress()).toBe(0.25);
  });

  it('dries slowly after rain, faster in sun, without changing during pause', () => {
    const wet = rainFilm(0, 1, 0.3, 10);
    expect(wet).toBeGreaterThan(0.9);
    expect(rainFilm(wet, 0, 1, 0)).toEqual(wet);
    expect(rainFilm(wet, 0, 1, 25)).toBeLessThan(rainFilm(wet, 0, 0.1, 25));
    expect(rainFilm(rainFilm(0, 1, 1, 3), 1, 1, 7)).toBeCloseTo(wet);
  });

  it('favors sheltered moist banks and keeps fern patches off submerged sites', () => {
    expect(fernSuitability(0.8, 0.9, -0.6, 1)).toBe(0);
    expect(fernSuitability(0.8, 0.9, 46, 1)).toBe(0);
    expect(fernSuitability(0.8, 0.7, 0.4, 0.4)).toBeGreaterThan(fernSuitability(0.8, 0.7, 8, 0.4));
    expect(fernSuitability(0.8, 0.7, 8, 0.8)).toBeGreaterThan(fernSuitability(0.38, 0.3, 8, 0.1));
  });

  it('moves ground contacts with animals and skips flying animals', () => {
    const light = new ForestLight();
    const animal = {
      active: true,
      speciesId: 'stegosaurus',
      scale: 1,
      x: 0,
      z: 0,
      heading: 0,
    } as FaunaRecord;
    const camera = new Vector3();
    light.update(0, camera, 0, 1, [], [animal]);
    const { data, width } = light.contact.image;
    const center = width * (width / 2) + width / 2;
    expect(data[center]).toBeGreaterThan(0);
    animal.x = 18;
    light.update(1, camera, 0, 1, [], [animal]);
    expect(data[center]).toBe(0);
    expect(data.some((v) => v > 0)).toBe(true);
    animal.speciesId = 'pterosaur';
    light.update(2, camera, 0, 1, [], [animal]);
    expect(data.some((v) => v > 0)).toBe(false);
    light.contact.dispose();
  });
});
