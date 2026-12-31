import type {
  FaunaEnvironmentInput,
  FaunaRecord,
  FaunaSpeciesConfig,
  NestKind,
  NestRecord,
} from '../data/types';

const SCRAPE_NEST_SPECIES = new Set<string>([
  'proganochelys',
  'ankylosaurus',
  'compsognathus',
  'coelophysis',
]);

const TWIG_NEST_SPECIES = new Set<string>([
  'triceratops',
  'edmontosaurus',
  'parasaurolophus',
  'allosaurus',
  'tyrannosaurus',
  'herrerasaurus',
  'postosuchus',
  'pterosaur',
]);

/**
 * Selects the ecologically matched 3D nest architecture for an egg-laying species:
 * - `'scrape'` for small dry, armored, and turtle species (`proganochelys`, `ankylosaurus`, `compsognathus`, `coelophysis`)
 * - `'twig'` for medium theropods, ornithopods, ceratopsians, and pterosaurs
 * - `'mound'` for large herbivores, sauropods, and semiaquatic crocodilians/spinosaurids (`bodyLengthM >= 6.0` or `semiaquatic`)
 */
export function chooseNestKindForSpecies(species: FaunaSpeciesConfig): NestKind {
  if (SCRAPE_NEST_SPECIES.has(species.id)) {
    return 'scrape';
  }
  if (TWIG_NEST_SPECIES.has(species.id)) {
    return 'twig';
  }
  if (species.locomotion === 'semiaquatic' || species.bodyLengthM >= 6.0) {
    return 'mound';
  }
  return 'twig';
}

/**
 * Returns true if `record` is one of the two breeding parents of `nest`.
 */
export function parentOfNest(record: FaunaRecord, nest: NestRecord): boolean {
  const serial = record.mind.serial;
  return serial === nest.parentASerial || serial === nest.parentBSerial;
}

/**
 * Advances egg-clutch incubation for a single guarded nest.
 * Sustained flooding (`nest.y <= env.waterLevel - 0.05` for >= 10s) results in `'lost'`.
 * Otherwise warmth depends on parent attendance and rain intensity until `progress >= 1` (`'hatch'`).
 */
export function stepNestIncubation(
  nest: NestRecord,
  env: Pick<FaunaEnvironmentInput, 'waterLevel' | 'rainIntensity'>,
  dt: number,
): 'waiting' | 'hatch' | 'lost' {
  if (dt <= 0 || !Number.isFinite(dt)) {
    return nest.progress >= 1 ? 'hatch' : 'waiting';
  }
  if (nest.y <= env.waterLevel - 0.05) {
    nest.floodedSeconds += dt;
    return nest.floodedSeconds >= 10 ? 'lost' : 'waiting';
  }
  nest.floodedSeconds = 0;
  const rain = Math.min(1, Math.max(0, env.rainIntensity));
  const warmth = (nest.attended ? 1.0 : 0.65) * (1 - 0.24 * rain);
  nest.progress = Math.min(1, nest.progress + (dt * warmth) / Math.max(10, nest.duration));
  return nest.progress >= 1 ? 'hatch' : 'waiting';
}
