import type { FaunaRecord, FaunaSpeciesConfig } from '../data/types';

type Steering = Pick<FaunaRecord, 'heading' | 'turnRate' | 'lookTurn' | 'tailTurn'>;
const limit = (v: number, bound: number) => Math.max(-bound, Math.min(bound, v));
export function wrapAngle(angle: number) {
  angle %= Math.PI * 2;
  if (angle > Math.PI) angle -= Math.PI * 2;
  if (angle < -Math.PI) angle += Math.PI * 2;
  return angle;
}

// Keep the selected side of a U-turn when a moving target crosses the rear axis.
// Integrate small angular steps even during accelerated simulation.
export function steer(
  a: Steering,
  target: number,
  maxRate: number,
  dt: number,
  response = 12,
) {
  if (dt <= 0) return;
  const steps = Math.max(1, Math.ceil(dt * 60));
  const h = dt / steps;
  const turnBlend = 1 - Math.exp(-response * h);
  const gazeBlend = 1 - Math.exp(-(response + 4) * h);
  const tailBlend = 1 - Math.exp(-0.3 * response * h);
  for (let i = 0; i < steps; i++) {
    let error = wrapAngle(target - a.heading);
    if (Math.abs(error) > 2.88 && error * a.turnRate < 0 && Math.abs(a.turnRate) > 0.05)
      error -= Math.sign(error) * Math.PI * 2;
    const wanted = limit(error * (response * (4.3 / 12)), maxRate);
    const previous = limit(a.turnRate, maxRate);
    a.turnRate = previous + (wanted - previous) * turnBlend;
    const arc = (previous + a.turnRate) * 0.5 * h;
    a.heading = wrapAngle(a.heading + arc);
    a.lookTurn += (limit(error * 1.55, 1) - a.lookTurn) * gazeBlend;
    a.tailTurn += (a.turnRate / Math.max(0.01, maxRate) - a.tailTurn) * tailBlend;
  }
}

export function settle(a: Steering, dt: number) {
  a.turnRate *= Math.exp(-12 * dt);
  a.lookTurn *= Math.exp(-9 * dt);
  a.tailTurn *= Math.exp(-3.6 * dt);
}

// A continuous arc through shallow bends, shorter foot travel for a pivot.
export function cornerSpeed(error: number) {
  return 0.15 + 0.85 * Math.pow(0.5 + 0.5 * Math.cos(error), 1.55);
}

// Depth range of the transition from grounded steps to a buoyant stroke.
// Shared by the shoal controller, close-up rigs and the model viewer.
export function swimDepth(s: FaunaSpeciesConfig, wet: number) {
  if (s.id === 'spinosaurus') return 1.55 + wet * 0.7;
  return Math.max(0.32, s.bodyHeightM * 0.45) * (0.7 + wet * 0.65);
}

export function immersion(s: FaunaSpeciesConfig, depth: number) {
  if (s.locomotion === 'aquatic') return 1;
  if (s.locomotion !== 'semiaquatic') return 0;
  const dry = swimDepth(s, 0);
  const t = Math.max(0, Math.min(1, (depth - dry) / (swimDepth(s, 1) - dry)));
  return t * t * (3 - 2 * t);
}

// Keep the same steering in the habitat and the model viewer. Long bodies
// take a wider arc. In water, yaw builds more slowly and the tail trails longer.
export function steerShore(
  a: Steering & { bank: number },
  s: FaunaSpeciesConfig,
  target: number,
  swim: number,
  dt: number,
) {
  const size = Math.min(1, s.bodyLengthM / 14);
  const rate = s.turnSpeedRadps * (0.96 - 0.12 * size - swim * (0.09 + 0.08 * size));
  steer(a, target, rate, dt, 8.4 - 1.5 * size - 2 * swim);
  const lean = -a.turnRate * (0.048 + 0.067 * swim);
  a.bank += (lean - a.bank) * (1 - Math.exp(-5 * dt));
  return cornerSpeed(wrapAngle(target - a.heading));
}

// Larger bodies take longer to load the outside leg. Keep the established
// species yaw limits and let the head anticipate the slower change in heading.
export function steerLand(
  a: Steering & { bank: number },
  s: FaunaSpeciesConfig,
  target: number,
  dt: number,
  rate = s.turnSpeedRadps,
) {
  const size = Math.min(1, s.bodyLengthM / 18);
  steer(a, target, rate, dt, 9.5 - 3.5 * size);
  const lean = limit(-a.turnRate * (s.locomotion === 'biped' ? 0.062 : 0.035), 0.135);
  a.bank += (lean - a.bank) * -Math.expm1(-6 * dt);
  return cornerSpeed(wrapAngle(target - a.heading));
}

// Ease into a new travel speed. Braking is quicker than accelerating and
// swimming animals carry momentum longer. Terrain and arrival still win.
export function travelSpeed(s: FaunaSpeciesConfig, previous: number, goal: number, swim: number, dt: number) {
  const size = Math.min(1, s.bodyLengthM / 16);
  const tau = (0.22 + 0.12 * size + 0.075 * swim) * (previous > goal ? 0.72 : 1);
  // At large speed changes, limit acceleration before easing into the
  // target. Split at the crossover so the result is independent of fps.
  const delta = goal - previous;
  const acceleration = (delta >= 0 ? 3.4 : 5.4) * (1 - 0.35 * size - swim * 0.1);
  const ramp = Math.max(0, Math.abs(delta) / acceleration - tau);
  if (dt <= ramp) return previous + Math.sign(delta) * acceleration * dt;
  const remaining = delta - Math.sign(delta) * acceleration * ramp;
  return goal - remaining * Math.exp(-(dt - ramp) / tau);
}

// Cycles per radian for a pivot. Quadrupeds must reposition the forefeet
// across a wider arc. Buoyancy gradually removes the extra ground contacts.
export function strideCycles(forwardCycles: number, radians: number, biped: boolean, swim: number) {
  return Math.hypot(forwardCycles, radians * (biped ? 0.57 : 0.82) * (1 - swim));
}
