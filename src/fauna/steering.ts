import type { FaunaRecord } from '../data/types';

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
export function steer(a: Steering, target: number, maxRate: number, dt: number) {
  if (dt <= 0) return;
  const steps = Math.max(1, Math.ceil(dt * 60));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    let error = wrapAngle(target - a.heading);
    if (Math.abs(error) > 2.88 && error * a.turnRate < 0 && Math.abs(a.turnRate) > 0.05)
      error -= Math.sign(error) * Math.PI * 2;
    const wanted = limit(error * 4.3, maxRate);
    const previous = limit(a.turnRate, maxRate);
    a.turnRate = previous + (wanted - previous) * (1 - Math.exp(-12 * h));
    const arc = (previous + a.turnRate) * 0.5 * h;
    a.heading = wrapAngle(a.heading + arc);
    a.lookTurn += (limit(error * 1.55, 1) - a.lookTurn) * (1 - Math.exp(-16 * h));
    a.tailTurn += (a.turnRate / Math.max(0.01, maxRate) - a.tailTurn) * (1 - Math.exp(-3.6 * h));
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
