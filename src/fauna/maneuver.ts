import type { FaunaRecord, FaunaSpeciesConfig } from '../data/types';
import { damp, strideMetres } from './gait';
import { strideCycles } from './steering';

type Travel = Pick<FaunaRecord, 'vx' | 'vz' | 'turnRate' | 'lookTurn' | 'tailTurn' | 'scale'>;

export function strokeEffort(spec: FaunaSpeciesConfig, speed: number, yawRate: number) {
  const flow = speed / spec.walkSpeedMps;
  return Math.min(1.25, 0.12 + 0.76 * Math.min(flow, 1) +
    0.23 * Math.max(0, flow - 1) + 0.25 * Math.abs(yawRate) / spec.turnSpeedRadps);
}

export function strokeRate(spec: FaunaSpeciesConfig, effort: number) {
  const cruise = spec.id === 'proganochelys' ? 2.42 : spec.id === 'spinosaurus' ? 2.92 :
    3.85 - 0.1 * spec.bodyLengthM;
  return cruise * (0.32 + 0.81 * effort);
}

// Per-animal history, advanced once per frame, never while posing bones.
// The tail follows a travelling bend even as the head starts the next turn.
export class Maneuver {
  readonly trail = new Float64Array(6);
  chest = 0;
  neck = 0;
  strideScale = 1;
  sweep = 0;
  effort = 0;
  phase = 0;

  constructor(spec: FaunaSpeciesConfig, a: Travel, seed: number) {
    this.phase = seed;
    this.trail.fill(a.tailTurn);
    this.effort = strokeEffort(spec, Math.hypot(a.vx, a.vz), a.turnRate);
  }

  advance(spec: FaunaSpeciesConfig, a: Travel, swim: number, dt: number) {
    if (dt <= 0) return;
    const size = Math.min(1, spec.bodyLengthM / 18);
    const yaw = Math.tanh(a.turnRate / spec.turnSpeedRadps);
    const speed = Math.hypot(a.vx, a.vz);
    const biped = spec.locomotion === 'biped' || spec.id === 'spinosaurus';
    const forward = speed / Math.max(0.01, strideMetres(spec.id, spec.bodyHeightM, biped) * a.scale);
    const cadence = strideCycles(forward, a.turnRate, biped, swim);
    // The forward and angular components share the same footfall clock.
    // Retain the final footprint as the body comes to rest.
    if (cadence > 0.025) {
      this.strideScale = damp(this.strideScale, forward / cadence, dt, 14);
      this.sweep = damp(this.sweep, (1 - swim) * a.turnRate / cadence, dt, 14);
    }
    const wet = spec.locomotion === 'semiaquatic';
    const effort = wet ? strokeEffort(spec, speed, a.turnRate) : 0;
    const steps = Math.max(1, Math.ceil(dt * 120));
    const h = dt / steps;
    const trailBlend = -Math.expm1(-h / (0.035 + 0.044 * size + 0.026 * swim));
    for (let n = 0; n < steps; n++) {
      this.neck = damp(this.neck, a.lookTurn, h, 18 - 6 * size);
      this.chest = damp(this.chest, yaw, h, 15 - 6 * size);
      let bend = this.chest * 0.74 + a.tailTurn * 0.26;
      for (let j = 0; j < this.trail.length; j++) {
        this.trail[j] += (bend - this.trail[j]) * trailBlend;
        bend = this.trail[j];
      }
      if (wet) {
        this.effort = damp(this.effort, effort, h, 6);
        this.phase += h * strokeRate(spec, this.effort);
      }
    }
  }
}
