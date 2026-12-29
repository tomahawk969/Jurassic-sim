import allosaurusJson from '../data/species/fauna/allosaurus.json';
import ankylosaurusJson from '../data/species/fauna/ankylosaurus.json';
import brachiosaurusJson from '../data/species/fauna/brachiosaurus.json';
import coelophysisJson from '../data/species/fauna/coelophysis.json';
import compsognathusJson from '../data/species/fauna/compsognathus.json';
import deinosuchusJson from '../data/species/fauna/deinosuchus.json';
import diplodocusJson from '../data/species/fauna/diplodocus.json';
import edmontosaurusJson from '../data/species/fauna/edmontosaurus.json';
import goniopholisJson from '../data/species/fauna/goniopholis.json';
import herrerasaurusJson from '../data/species/fauna/herrerasaurus.json';
import leptocleidusJson from '../data/species/fauna/leptocleidus.json';
import parasaurolophusJson from '../data/species/fauna/parasaurolophus.json';
import phytosaurJson from '../data/species/fauna/phytosaur.json';
import plateosaurusJson from '../data/species/fauna/plateosaurus.json';
import postosuchusJson from '../data/species/fauna/postosuchus.json';
import proganochelysJson from '../data/species/fauna/proganochelys.json';
import pterosaurJson from '../data/species/fauna/pterosaur.json';
import spinosaurusJson from '../data/species/fauna/spinosaurus.json';
import stegosaurusJson from '../data/species/fauna/stegosaurus.json';
import triceratopsJson from '../data/species/fauna/triceratops.json';
import tyrannosaurusJson from '../data/species/fauna/tyrannosaurus.json';
import type { EraConfig, FaunaSpeciesConfig } from '../data/types';

const ALL_FAUNA_SPECIES: readonly FaunaSpeciesConfig[] = [
  // Late Triassic
  plateosaurusJson as FaunaSpeciesConfig,
  coelophysisJson as FaunaSpeciesConfig,
  herrerasaurusJson as FaunaSpeciesConfig,
  postosuchusJson as FaunaSpeciesConfig,
  phytosaurJson as FaunaSpeciesConfig,
  proganochelysJson as FaunaSpeciesConfig,
  // Late Jurassic
  brachiosaurusJson as FaunaSpeciesConfig,
  diplodocusJson as FaunaSpeciesConfig,
  stegosaurusJson as FaunaSpeciesConfig,
  allosaurusJson as FaunaSpeciesConfig,
  compsognathusJson as FaunaSpeciesConfig,
  pterosaurJson as FaunaSpeciesConfig,
  goniopholisJson as FaunaSpeciesConfig,
  // Late Cretaceous
  tyrannosaurusJson as FaunaSpeciesConfig,
  triceratopsJson as FaunaSpeciesConfig,
  edmontosaurusJson as FaunaSpeciesConfig,
  ankylosaurusJson as FaunaSpeciesConfig,
  parasaurolophusJson as FaunaSpeciesConfig,
  deinosuchusJson as FaunaSpeciesConfig,
  spinosaurusJson as FaunaSpeciesConfig,
  leptocleidusJson as FaunaSpeciesConfig,
];

const FAUNA_SPECIES_MAP = new Map<string, FaunaSpeciesConfig>(
  ALL_FAUNA_SPECIES.map((species) => [species.id, species]),
);

/**
 * Returns the static configuration for a single fauna species by id.
 */
export function getFaunaSpecies(id: string): FaunaSpeciesConfig | undefined {
  return FAUNA_SPECIES_MAP.get(id);
}

/**
 * Returns all fauna species enabled for the given geological era in order of
 * the era's `faunaSpeciesIds` list.
 */
export function getFaunaSpeciesForEra(era: EraConfig): FaunaSpeciesConfig[] {
  const result: FaunaSpeciesConfig[] = [];
  for (let i = 0; i < era.faunaSpeciesIds.length; i += 1) {
    const species = FAUNA_SPECIES_MAP.get(era.faunaSpeciesIds[i]);
    if (species !== undefined && species.eras.includes(era.id)) {
      result.push(species);
    }
  }
  return result;
}

/**
 * Returns all registered fauna species configurations across all eras.
 */
export function getAllFaunaSpecies(): readonly FaunaSpeciesConfig[] {
  return ALL_FAUNA_SPECIES;
}
