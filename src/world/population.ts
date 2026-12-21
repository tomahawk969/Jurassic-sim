import type { FaunaDiet, FaunaStats, FaunaSpeciesConfig } from '../data/types';
import { SimulationClock } from '../core/time';
import type { Climate } from './fieldStudy';

export type Observation = Record<FaunaDiet, number> & { time: number; climate: Climate };
export const diets: FaunaDiet[] = ['herbivore', 'carnivore', 'piscivore'];

// Five seconds of simulation time are twelve minutes on the valley clock.
// Sampling on ticks keeps the same observations at every display speed.
export class Population {
  readonly points: Observation[] = [];
  readonly groups: FaunaDiet[];
  private readonly species: Pick<FaunaSpeciesConfig, 'id' | 'diet'>[];

  constructor(species: readonly Pick<FaunaSpeciesConfig, 'id' | 'diet'>[]) {
    this.species = species.slice();
    this.groups = diets.filter((group) => species.some((sp) => sp.diet === group));
  }

  record(time: number, climate: Climate, counts: FaunaStats['bySpecies']) {
    const point: Observation = { time, climate, herbivore: 0, carnivore: 0, piscivore: 0 };
    for (const { id, diet } of this.species) point[diet] += counts[id] ?? 0;
    this.points.push(point);
    if (this.points.length > SimulationClock.DAY_DURATION_SECONDS / 5 + 1) this.points.shift();
  }
}
