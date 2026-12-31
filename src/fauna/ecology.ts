import type { FaunaRecord, AnimalMemory } from '../data/types';
import { SeededRandom } from '../core/seededRandom';

export function newMemory(seed: string, serial: number): AnimalMemory {
  const rng = new SeededRandom(seed + '::mind::' + serial);
  return {
    serial,
    roost: null,
    caution: rng.range(0.68, 1.28),
    stress: 0,
    water: null,
    food: null,
    danger: null,
    avoid: null,
    guardian: -1,
    feeding: 0,
    scanning: 0,
    meat: 0,
    guarding: false,
    intent: 'none',
  };
}

export function elapse(m: AnimalMemory, dt: number, resting: boolean) {
  m.stress = Math.max(0, m.stress - dt * (resting ? 0.024 : 0.011));
  m.scanning = Math.max(0, m.scanning - dt);
  if (m.water && (m.water.ttl -= dt) <= 0) m.water = null;
  if (m.food && (m.food.ttl -= dt) <= 0) m.food = null;
  if (m.danger && (m.danger.ttl -= dt) <= 0) m.danger = null;
  if (m.avoid && (m.avoid.ttl -= dt) <= 0) m.avoid = null;
}
export function danger(m: AnimalMemory, x: number, z: number) {
  m.danger = { x, z, ttl: 110 };
  m.stress = Math.min(1, m.stress + 0.62 * m.caution);
  m.scanning = 0;
}
export function risk(m: AnimalMemory, x: number, z: number) {
  const d = m.danger;
  const a = m.avoid;
  return (
    (d ? Math.max(0, 38 - Math.hypot(d.x - x, d.z - z)) * m.caution * Math.min(1, d.ttl / 55) : 0) +
    (a && (x - a.x) ** 2 + (z - a.z) ** 2 < 100 ? 60 : 0)
  );
}

export function canProtect(adult: FaunaRecord, child: FaunaRecord) {
  return (
    child.ageStage === 'juvenile' &&
    adult.ageStage === 'adult' &&
    adult.active &&
    adult.state !== 'die' &&
    adult.state !== 'sleep' &&
    adult.speciesId === child.speciesId &&
    adult.herdId === child.herdId &&
    adult.energy > 0.16 &&
    adult.health > 0.52 &&
    (adult.x - child.x) ** 2 + (adult.z - child.z) ** 2 < 14 ** 2
  );
}
export function consumeMeat(carcass: AnimalMemory, need: number) {
  const taken = Math.min(carcass.meat, need);
  carcass.meat -= taken;
  return taken;
}

export function activityKey(a: FaunaRecord) {
  const intent = a.mind.intent;
  if (a.state === 'flee') {
    if (a.mind.guarding) return 'study.guard';
    if (intent === 'evacuateHazard') return 'faunaIntent.evacuateHazard';
    return 'faunaState.flee';
  }
  if (a.state === 'hunt') {
    if (intent === 'packFlank') return 'faunaIntent.packFlank';
    return 'faunaState.hunt';
  }
  if (a.state === 'drink') {
    if (!a.mind.feeding) {
      if (intent === 'waterfallVisit') return 'faunaIntent.waterfallVisit';
      if (intent === 'riverDrink') return 'faunaIntent.riverDrink';
      if (intent === 'morningDrink') return 'faunaIntent.morningDrink';
      return 'study.seekWater';
    }
    return 'faunaState.drink';
  }
  if (a.state === 'graze') {
    if (!a.mind.feeding) return 'study.seekFood';
    return 'faunaState.graze';
  }
  if (a.state === 'sleep') {
    if (intent === 'denRest') return 'activity.denRest';
    if (intent === 'bask') return 'activity.bask';
    if (intent === 'guardNest') return 'activity.guardNest';
    if (intent === 'shelter') return 'faunaIntent.shelter';
    if (intent === 'shadeRest') return 'faunaIntent.shadeRest';
    if (intent === 'roost') return 'faunaIntent.roost';
    return 'faunaState.sleep';
  }
  if (a.state === 'wander') {
    if (intent === 'guardNest') return 'activity.guardNest';
    if (a.mind.scanning > 0) return 'study.scan';
    if (intent === 'bask') return 'activity.bask';
    if (intent === 'denRest') return 'activity.denRest';
    if (intent === 'seekShelter') return 'faunaIntent.seekShelter';
    if (intent === 'seasonalMigrate') return 'faunaIntent.seasonalMigrate';
    if (intent === 'herdMigrate') return 'faunaIntent.herdMigrate';
    if (intent === 'patrol') return 'faunaIntent.patrol';
    if (intent === 'bedDown') return 'faunaIntent.bedDown';
    if (intent === 'waterfallVisit') return 'faunaIntent.waterfallVisit';
    if (intent === 'roost') return 'faunaIntent.roost';
    if (intent === 'soar') return 'faunaIntent.soar';
  }
  return 'faunaState.' + a.state;
}
