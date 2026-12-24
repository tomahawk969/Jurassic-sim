// A complete stride is measured from one footfall to the next of the same foot.
export function strideMetres(id: string, height: number, biped: boolean): number {
  if (id === 'brachiosaurus') return 3.95;
  if (id === 'stegosaurus') return 1.84;
  if (id === 'allosaurus') return 2.95;
  if (id === 'plateosaurus') return 2.36;
  if (id === 'diplodocus') return 3.22;
  return height * (biped ? 0.92 : 0.53);
}

export function contactFraction(biped: boolean, run: boolean): number {
  return biped ? (run ? 0.5 : 0.59) : run ? 0.55 : 0.68;
}

// During stance the foot moves back at constant ground speed. A quintic
// return arc carries it forward with matched velocity at the two contacts.
export function reach(t: number, duty: number): number {
  const s = Math.max(0, (t - duty) / (1 - duty));
  return duty * 0.5 - t + s * s * s * (10 + s * (-15 + 6 * s));
}

export function clearance(t: number, duty: number): number {
  return t < duty ? 0 : Math.sin((Math.PI * (t - duty)) / (1 - duty)) ** 2;
}

// Equivalent response at different frame rates, including when paused.
export function damp(current: number, target: number, dt: number, rate: number) {
  return current + (target - current) * -Math.expm1(-rate * dt);
}

export class GaitBlend {
  weight = 0;
  run = 0;

  update(speed: number, walkSpeed: number, running: boolean, dt: number, reset = false) {
    const target = Math.min(1, speed / Math.max(0.05, walkSpeed * 0.26));
    this.weight = reset ? target : damp(this.weight, target, dt, 14);
    this.run = reset ? Number(running) : damp(this.run, Number(running), dt, 9);
  }

  duty(biped: boolean) {
    const walk = contactFraction(biped, false);
    return walk + (contactFraction(biped, true) - walk) * this.run;
  }

  phase(cycle: number, biped: boolean, front: boolean, side: number) {
    const offset = biped
      ? front
        ? 0.5
        : 0
      : (1 - side) * 0.5 + (front ? 0.76 - 0.24 * this.run : 0);
    return (cycle + offset) % 1;
  }

  lift(t: number, duty: number) {
    return clearance(t, duty) * this.weight * (1 + 0.25 * this.run);
  }
}
