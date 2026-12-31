import type {
  DayPhase,
  FaunaEnvironmentInput,
  FaunaRecord,
  FaunaSpeciesConfig,
} from '../data/types';

export type WaterSpotKind = 'lake' | 'river' | 'waterfall';

export interface TaggedWaterSpot {
  x: number;
  z: number;
  groundY: number;
  kind: WaterSpotKind;
}

export type Chronotype = 'diurnal' | 'crepuscular' | 'cathemeral';

export type HerdPhase =
  | 'morningWater'
  | 'forageGrove'
  | 'middayRefuge'
  | 'eveningWater'
  | 'nightBedding'
  | 'seasonalMigration';

export interface HerdDirective {
  herdId: number;
  speciesId: string;
  goalX: number;
  goalZ: number;
  homeX: number;
  homeZ: number;
  phase: HerdPhase;
  replanTimer: number;
  lastDayPhase: DayPhase;
  migratingSeasonally: boolean;
}

export interface DiurnalDrives {
  drinkThreshold: number;
  eatThreshold: number;
  huntThreshold: number;
  sleepEnergyMax: number;
  sleepChance: number;
  preferShadeRest: boolean;
  preferWaterfallCool: boolean;
  preferStormShelter: boolean;
  preferDenRest: boolean;
  preferBasking: boolean;
  isActiveHuntWindow: boolean;
  isNightRestWindow: boolean;
}

/**
 * Classifies each Mesozoic species into its ecological activity chronotype.
 */
export function getSpeciesChronotype(species: FaunaSpeciesConfig): Chronotype {
  if (species.diet === 'carnivore') {
    if (
      species.id === 'coelophysis' ||
      species.id === 'herrerasaurus' ||
      species.id === 'allosaurus'
    ) {
      return 'crepuscular';
    }
    return 'cathemeral';
  }
  return 'diurnal';
}

/**
 * Whether a carnivore species coordinates multi-individual pack hunting and flanking.
 */
export function isPackHunterSpecies(speciesId: string): boolean {
  return (
    speciesId === 'coelophysis' ||
    speciesId === 'compsognathus' ||
    speciesId === 'allosaurus' ||
    speciesId === 'herrerasaurus' ||
    speciesId === 'tyrannosaurus'
  );
}

/**
 * Computes time-of-day, weather, and seasonal behavioral drive thresholds so
 * dinosaurs follow a structured 24-hour rhythm instead of aimless wandering.
 */
export function computeDiurnalDrives(
  species: FaunaSpeciesConfig,
  env: FaunaEnvironmentInput,
): DiurnalDrives {
  const chronotype = getSpeciesChronotype(species);
  const phase = env.dayPhase;
  const isStorm = env.rainIntensity >= 0.42;
  const isHotMidday =
    phase === 'day' && env.sunlightLevel > 0.65 && env.shadeSeekingBias > 0.36;
  const isDry = env.thirstRateMultiplier > 1.06;

  if (species.locomotion === 'flying') {
    return {
      drinkThreshold: phase === 'dawn' ? 0.30 : 0.46,
      eatThreshold: phase === 'dawn' || phase === 'day' ? 0.28 : 0.48,
      huntThreshold: 1,
      sleepEnergyMax: phase === 'night' ? 0.88 : isStorm ? 0.82 : 0.28,
      sleepChance: phase === 'night' ? 0.86 : isStorm ? 0.72 : 0.25,
      preferShadeRest: false,
      preferWaterfallCool: false,
      preferStormShelter: env.rainIntensity >= 0.48,
      preferDenRest: false,
      preferBasking: false,
      isActiveHuntWindow: phase === 'dawn' || phase === 'day',
      isNightRestWindow: phase === 'night',
    };
  }

  const sunnyBaskingWindow =
    species.locomotion === 'semiaquatic' &&
    phase === 'day' &&
    env.rainIntensity < 0.2 &&
    env.sunlightLevel > 0.6;

  if (species.diet === 'carnivore') {
    const peakHunt =
      chronotype === 'crepuscular'
        ? phase === 'dawn' || phase === 'dusk'
        : phase === 'dawn' || phase === 'day' || phase === 'dusk';
    const nightRest = phase === 'night';
    return {
      drinkThreshold:
        (phase === 'dawn' || phase === 'dusk' ? 0.34 : 0.48) - (isDry ? 0.08 : 0),
      eatThreshold: peakHunt ? 0.28 : 0.42,
      huntThreshold: peakHunt ? 0.26 : phase === 'night' ? 0.40 : 0.36,
      // Fed predators nap during hot midday or night like modern apex carnivores.
      sleepEnergyMax: nightRest ? 0.84 : isHotMidday ? 0.74 : 0.30,
      sleepChance: nightRest ? 0.72 : isHotMidday ? 0.52 : 0.24,
      preferShadeRest: isHotMidday,
      preferWaterfallCool: isHotMidday && isDry,
      preferStormShelter: isStorm,
      preferDenRest: nightRest || isHotMidday || isStorm,
      preferBasking: sunnyBaskingWindow,
      isActiveHuntWindow: peakHunt,
      isNightRestWindow: nightRest,
    };
  }

  // Diurnal herbivores: dawn drink -> morning/afternoon graze & midday shade/waterfall -> dusk drink & bed down -> night communal sleep.
  const drinkThreshold =
    (phase === 'dawn'
      ? 0.26
      : phase === 'dusk'
        ? 0.30
        : 0.46) -
    0.10 * Math.max(0, env.thirstRateMultiplier - 1);

  const eatThreshold =
    phase === 'day' ? 0.24 : phase === 'dawn' || phase === 'dusk' ? 0.28 : 0.62;

  return {
    drinkThreshold: Math.max(0.18, drinkThreshold),
    eatThreshold,
    huntThreshold: 1,
    sleepEnergyMax: phase === 'night' ? 0.90 : isHotMidday ? 0.72 : 0.26,
    sleepChance: phase === 'night' ? 0.88 : isHotMidday ? 0.46 : 0.22,
    preferShadeRest: isHotMidday,
    preferWaterfallCool: (phase === 'day' || phase === 'dawn') && (isDry || env.shadeSeekingBias > 0.34),
    preferStormShelter: isStorm,
    preferDenRest: false,
    preferBasking: sunnyBaskingWindow,
    isActiveHuntWindow: false,
    isNightRestWindow: phase === 'night',
  };
}

/**
 * Computes a coordinated pack-hunt intercept point.
 * - `role === 0`: direct lead intercept on prey's predicted trajectory.
 * - `role === -1 | 1`: flanking intercept angled ±42° ahead of prey motion,
 *   tightening smoothly to direct strike once within 11m.
 */
export function computePackIntercept(
  hunter: FaunaRecord,
  prey: FaunaRecord,
  role: -1 | 0 | 1,
  chaseSpeed: number,
  edgeLimit: number,
  out: { x: number; z: number },
): void {
  const dx = prey.x - hunter.x;
  const dz = prey.z - hunter.z;
  const dist = Math.hypot(dx, dz);
  const preySpeed = Math.hypot(prey.vx, prey.vz);

  const leadTime =
    preySpeed > 0.3 ? Math.min(2.0, dist / Math.max(1.2, chaseSpeed)) : 0;
  let aimX = prey.x + prey.vx * leadTime;
  let aimZ = prey.z + prey.vz * leadTime;

  if (role !== 0 && dist > 10.5) {
    // Determine forward reference vector from prey velocity (or hunter->prey axis if prey is still)
    let refX: number;
    let refZ: number;
    if (preySpeed > 0.45) {
      refX = prey.vx / preySpeed;
      refZ = prey.vz / preySpeed;
    } else if (dist > 0.01) {
      refX = dx / dist;
      refZ = dz / dist;
    } else {
      refX = Math.sin(prey.heading);
      refZ = Math.cos(prey.heading);
    }

    // Perpendicular flank vector pointing left (-1) or right (+1) of prey's travel path
    const perpX = -refZ * role;
    const perpZ = refX * role;
    const flankBlend = Math.min(1, (dist - 10.5) / 18);
    const flankOffset = (8.5 + Math.min(10, dist * 0.25)) * flankBlend;
    const aheadOffset = 6.5 * flankBlend;

    aimX = prey.x + refX * aheadOffset + perpX * flankOffset;
    aimZ = prey.z + refZ * aheadOffset + perpZ * flankOffset;
  }

  out.x = Math.max(-edgeLimit + 4, Math.min(edgeLimit - 4, aimX));
  out.z = Math.max(-edgeLimit + 4, Math.min(edgeLimit - 4, aimZ));
}
