// A complete stride is measured from one footfall to the next of the same foot.
export function strideMetres(id: string, height: number, biped: boolean): number {
  if (id === 'brachiosaurus') return 3.95;
  if (id === 'stegosaurus') return 1.84;
  if (id === 'allosaurus') return 2.95;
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
