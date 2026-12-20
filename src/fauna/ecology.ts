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
  if (a.state === 'flee' && a.mind.guarding) return 'study.guard';
  if (a.mind.scanning > 0 && a.state === 'wander') return 'study.scan';
  if (!a.mind.feeding && a.state === 'drink') return 'study.seekWater';
  if (!a.mind.feeding && a.state === 'graze') return 'study.seekFood';
  return 'faunaState.' + a.state;
}
