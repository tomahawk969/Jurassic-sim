import araucariaJson from '../data/species/araucaria.json';
import cycadJson from '../data/species/cycad.json';
import earlyConiferJson from '../data/species/early-conifer.json';
import floweringShrubJson from '../data/species/flowering-shrub.json';
import ginkgoJson from '../data/species/ginkgo.json';
import groundFernJson from '../data/species/ground-fern.json';
import horsetailJson from '../data/species/horsetail.json';
import magnoliaJson from '../data/species/magnolia.json';
import metasequoiaJson from '../data/species/metasequoia.json';
import palmJson from '../data/species/palm.json';
import tempskyaJson from '../data/species/tempskya.json';
import treeFernJson from '../data/species/tree-fern.json';
import williamsoniaJson from '../data/species/williamsonia.json';
import wollemiaJson from '../data/species/wollemia.json';
import type { EraConfig, FloraSpeciesConfig } from '../data/types';

const ALL_FLORA_SPECIES: readonly FloraSpeciesConfig[] = [
  araucariaJson as FloraSpeciesConfig,
  treeFernJson as FloraSpeciesConfig,
  cycadJson as FloraSpeciesConfig,
  ginkgoJson as FloraSpeciesConfig,
  groundFernJson as FloraSpeciesConfig,
  earlyConiferJson as FloraSpeciesConfig,
  horsetailJson as FloraSpeciesConfig,
  magnoliaJson as FloraSpeciesConfig,
  palmJson as FloraSpeciesConfig,
  floweringShrubJson as FloraSpeciesConfig,
  williamsoniaJson as FloraSpeciesConfig,
  wollemiaJson as FloraSpeciesConfig,
  metasequoiaJson as FloraSpeciesConfig,
  tempskyaJson as FloraSpeciesConfig,
];

const FLORA_SPECIES_MAP = new Map<string, FloraSpeciesConfig>(
  ALL_FLORA_SPECIES.map((species) => [species.id, species]),
);

/**
 * Returns the static configuration for a single flora species by id.
 */
export function getFloraSpecies(id: string): FloraSpeciesConfig | undefined {
  return FLORA_SPECIES_MAP.get(id);
}

/**
 * Returns all flora species enabled for the given geological era in order of
 * the era's `floraSpeciesIds` list.
 */
export function getFloraSpeciesForEra(era: EraConfig): FloraSpeciesConfig[] {
  const result: FloraSpeciesConfig[] = [];
  for (let i = 0; i < era.floraSpeciesIds.length; i += 1) {
    const species = FLORA_SPECIES_MAP.get(era.floraSpeciesIds[i]);
    if (species !== undefined && species.eras.includes(era.id)) {
      result.push(species);
    }
  }
  return result;
}

/**
 * Returns all registered flora species configurations across all eras.
 */
export function getAllFloraSpecies(): readonly FloraSpeciesConfig[] {
  return ALL_FLORA_SPECIES;
}
