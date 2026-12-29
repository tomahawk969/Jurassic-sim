// One repeatable field for the preview, studio and exported model.
// The broad colour variation survives minification. Only the close views
// resolve individual raised scales, creases, and the grain inside each scale.
const size = 512;
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const blend = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number) => x * x * (3 - 2 * x);

export function integument() {
  let seed = 91837;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
  const lattice = Float32Array.from({ length: 256 * 256 }, rand);
  function noise(x: number, y: number, n: number) {
    const X = x * n,
      Y = y * n,
      i = Math.floor(X),
      j = Math.floor(Y),
      mask = n - 1;
    const l = i & mask,
      r = (i + 1) & mask,
      a = (j & mask) * 256,
      b = ((j + 1) & mask) * 256;
    const dx = smooth(X - i);
    return blend(
      blend(lattice[a + l], lattice[a + r], dx),
      blend(lattice[b + l], lattice[b + r], dx),
      smooth(Y - j),
    );
  }
  const nx = 31,
    ny = 38;
  const sites = Array.from({ length: nx * ny }, () => [
    rand() * 0.76 + 0.12,
    rand() * 0.76 + 0.12,
    rand(),
  ]);
  const relief = new Float32Array(size * size);
  const pigment = new Float32Array(size * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x,
        u = x / size,
        v = y / size;
      const clouds = noise(u, v, 4),
        stain = noise(u, v, 16),
        grain = noise(u, v, 128);
      const warp = 0.56 * noise(u, v, 8) + 0.34 * noise(u, v, 32) + 0.1 * grain;
      const a = nx * u + 1.62 * warp,
        b = ny * v + 1.47 * noise(v, u, 8) + 0.39 * noise(v, u, 32) + 0.08 * grain;
      const col = Math.floor(a),
        row = Math.floor(b);
      let first = 10,
        second = 10,
        tone = 0;
      for (let j = row - 1; j <= row + 1; j++)
        for (let k = col - 1; k <= col + 1; k++) {
          const point = sites[((j + ny) % ny) * nx + ((k + nx) % nx)];
          const d = (k + point[0] - a) ** 2 + (j + point[1] - b) ** 2;
          if (d < first) {
            second = first;
            first = d;
            tone = point[2];
          } else if (d < second) second = d;
        }
      const edge = Math.sqrt(second) - Math.sqrt(first);
      const crown = smooth(clamp(edge * 5.8));
      const seam = Math.max(0, 1 - 11 * edge);
      const grit = 0.48 * (grain - 0.5) + 0.3 * (noise(u, v, 256) - 0.5) + 0.22 * (rand() - 0.5);
      const wrinkle =
        Math.max(0, 1 - 7 * Math.abs(Math.sin(Math.PI * (v * 11 + u * 2 + warp * 2.25)))) * stain;
      const blotch = 0.46 * clouds + 0.31 * stain + 0.15 * noise(u, v, 32) + 0.08 * noise(u, v, 64);
      // Irregular keeled scales break up the fine, flat polygon mosaic.
      const keel = smooth(clamp((tone - 0.63) * 3.6)) * crown * Math.exp(-4.3 * first);
      const pores = smooth(clamp((noise(u, v, 256) - 0.72) * 4)) * crown;
      relief[i] =
        0.39 * keel -
        0.135 * pores +
        0.47 * crown -
        0.235 * first +
        0.17 * tone +
        0.25 * grit -
        0.25 * wrinkle;
      pigment[i] = clamp(
        0.79 +
          0.106 * keel -
          0.085 * pores +
          0.72 * (blotch - 0.5) +
          0.21 * (tone - 0.5) +
          0.39 * grit -
          0.21 * (1 - crown) -
          0.165 * seam -
          0.19 * wrinkle -
          0.1 * smooth(clamp((0.28 - stain) * 6)),
      );
    }
  const shading = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4),
    normal = new Uint8Array(size * size * 4);
  for (let i = 0; i < shading.length; i++) {
    const x = i % size,
      row = i - x;
    const dx = 0.79 * (relief[row + ((x + 511) % size)] - relief[row + ((x + 1) % size)]);
    const dy =
      0.79 *
      (relief[(i + shading.length - size) % shading.length] - relief[(i + size) % shading.length]);
    const nz = 1 / Math.hypot(1, dx, dy);
    shading[i] = Math.sqrt(pigment[i]) * (1.16 + 0.34 * dx + 0.53 * dy + 0.22 * (nz - 1));
    const j = 4 * i;
    albedo[j] = albedo[j + 1] = albedo[j + 2] = 255 * pigment[i];
    normal[j] = 128 + 127 * dx * nz;
    normal[j + 1] = 128 + 127 * dy * nz;
    normal[j + 2] = 128 + 127 * nz;
    normal[j + 3] = albedo[j + 3] = 255;
  }
  // Solid features (teeth, cornea, pupil) are assigned the origin.
  for (const i of [0, 511, 512 * 511, 512 * 512 - 1]) {
    shading[i] = 1;
    albedo.fill(255, i * 4, i * 4 + 3);
    normal.set([128, 128, 255], 4 * i);
  }
  return { size, normal, albedo, shading };
}
