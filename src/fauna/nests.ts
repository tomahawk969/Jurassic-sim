import type { FaunaEnvironmentInput, FaunaRecord } from '../data/types';

// A nest represents one viable egg. Duration is scaled to the simulation's
// compressed life cycle, not a palaeontological estimate of incubation time.
export interface Nest {
  x: number;
  y: number;
  z: number;
  radius: number;
  index: number;
  herd: number;
  first: number;
  second: number;
  homeX: number;
  homeZ: number;
  duration: number;
  progress: number;
  flooded: number;
  attended: boolean;
}
export function parentOf(a: FaunaRecord, n: Nest) {
  return a.mind.serial === n.first || a.mind.serial === n.second;
}
export function incubation(
  n: Nest,
  env: Pick<FaunaEnvironmentInput, 'waterLevel' | 'rainIntensity'>,
  dt: number,
) {
  if (n.y <= env.waterLevel) {
    n.flooded += dt;
    return n.flooded >= 10 ? 'lost' : 'waiting';
  }
  n.flooded = 0;
  const warmth = (n.attended ? 1 : 0.7) * (1 - 0.23 * env.rainIntensity);
  n.progress = Math.min(1, n.progress + (dt * warmth) / n.duration);
  return n.progress >= 1 ? 'hatch' : 'waiting';
}

export function familyLabel(
  a: FaunaRecord,
  nests: readonly Nest[],
  label: (key: string) => string,
) {
  const nest = nests.find((n) => parentOf(a, n));
  if (nest) return ' · ' + label('nest') + ' ' + Math.floor(nest.progress * 100) + '%';
  return a.ageStage === 'juvenile' && a.mind.guardian >= 0
    ? ' · ' + label('guardian') + ' #' + a.mind.guardian
    : '';
}
