import { Color, MathUtils } from 'three';
import type { FaunaSpeciesConfig } from '../data/types';
import { boneTree, sides } from './motion';
import { sculpt, surface, type Loft, type Oval, type Row, type Tint, type Weights } from './sculpt';
import { anatomy, type Profile, type Socket } from './profiles';
import { flyingReptile } from './flight';
import { freshwater, waterAnimal } from './freshwater';
import { facialPlan } from './speciesHead';
const { abs, sin, cos, exp } = Math;
const smooth = (x: number) => MathUtils.smoothstep(x, 0, 1);
const bell = (x: number) => exp(-x * x);
const horn = 0x342d23;

function pigments(spec: FaunaSpeciesConfig, p: Profile, face: ReturnType<typeof facialPlan>) {
  const top = new Color(spec.colors.primary),
    light = new Color(spec.colors.secondary),
    accent = new Color(spec.colors.accent);
  const dark = top.clone().multiplyScalar(0.27);
  const belly = light.clone().lerp(new Color(0xe4cf9f), 0.54);
  const bone = new Color(0xdac696);
  const frequency = Math.max(0.71, 2.88 / p.hip[1]);
  function paint(tint: Tint, x: number, y: number, z: number, up: number) {
    if (typeof tint === 'number') return new Color(tint);
    const a = x * frequency,
      b = y * frequency,
      c = abs(z) * frequency;
    const cloud =
      0.5 +
      0.217 * sin(a * 6 + sin(4 * b) + 3 * c) +
      0.17 * cos(11 * b + 8 * c - 9 * a) +
      0.105 * sin(23 * a + 12 * b) * cos(23 * c - 17 * b);
    const col = top.clone().lerp(light, cloud * 0.83);
    if (tint === 'crest')
      return col
        .lerp(bone, 0.64 + up * 0.14)
        .multiplyScalar(0.82 + 0.24 * cloud + 0.104 * cos(a * 120 + b * 7));
    if (tint === 'brow' && spec.id === 'spinosaurus' && y > 2.8 && x < 2.82) {
      const sun = bell((y - 3.96) / 0.45) * bell((x - 0.1) / 1.63);
      return col
        .lerp(accent, 0.25 + 0.7 * smooth((y - 2.78) * 1.44))
        .lerp(bone, 0.39 * sun)
        .multiplyScalar(0.75 + 0.26 * cloud + 0.21 * cos(21 * x + 1.4 * y));
    }
    if (tint === 'brow' && (p.face === 'hunter' || p.face === 'blade' || p.face === 'long')) {
      const [u, v] = face.local(x, y);
      const wear = sin(u * 145 - v * 24 + 1.1 * cos(v * 27));
      return col
        .lerp(accent, 0.46 * smooth((v - 0.281) * 6.2))
        .multiplyScalar(0.69 + 0.31 * cloud + 0.17 * wear);
    }
    if (tint === 'brow')
      return col
        .lerp(accent, 0.73 + 0.25 * sin(8 * a + 3 * b))
        .multiplyScalar(0.71 + 0.39 * cloud + 0.12 * cos(54 * a - 12 * b));
    if (tint === 'lid') return col.lerp(accent, 0.42).multiplyScalar(0.81);
    if (tint === 'limb')
      return col
        .lerp(
          dark,
          0.58 * smooth(1 - b * 1.65) +
            0.16 * (1 + cos(a * 6 + 9 * b + c)) +
            0.094 * sin(23 * b + 7 * a) * cos(14 * a + 9 * c),
        )
        .multiplyScalar(0.74 + 0.45 * cloud);
    if (tint !== 'hide') {
      const [u, v] = face.local(x, y);
      const hunterJaw = p.face === 'hunter' || p.face === 'long' || p.face === 'blade';
      const beak = p.face === 'beak' || p.face === 'bill';
      const eye = bell((v - 0.172 + 0.17 * (u - 0.241)) / 0.144) * bell((u - 0.204) / 0.299);
      col.lerp(dark, 0.89 * eye).lerp(accent, (hunterJaw ? 0.22 : 0.41) * smooth((v - 0.177) * 5));
      if (tint === 'mandible' || tint === 'chin')
        col.lerp(belly, (hunterJaw ? 0.13 : 0.23) + 0.22 * cloud + 0.29 * smooth((-v - 0.23) * 4));
      const mask = bell((v - 0.169 + 0.45 * (u - 0.26)) / 0.099) * bell((u - 0.27) / 0.335);
      col.lerp(dark, mask * 0.64);
      col.lerp(
        belly,
        0.24 * bell((v - 0.064 + 0.58 * (u - 0.21)) / 0.058) * bell((u - 0.26) / 0.316),
      );
      if (beak)
        col
          .lerp(bone, 0.83 * smooth((u - 0.711) * 6))
          .multiplyScalar(1 - 0.525 * smooth((u - 0.83) * 7));
      // Orbit to snout markings follow the cheekbone and upper tooth row.
      const streak = bell(
        (v -
          0.202 +
          (u - 0.27) * (p.face === 'bill' ? 0.68 : hunterJaw ? 0.145 : 0.335) -
          0.015 * sin(28 * u)) /
          0.069,
      );
      const scaleDots = sin(52 * u + 2.6 * cos(v * 24)) * cos(v * 34 + u * 32);
      const mottling = smooth((scaleDots - 0.15) * 1.91);
      col.lerp(dark, streak * 0.82 * bell((u - 0.354) / 0.391));
      col.lerp(dark, 0.59 * mottling);
      if (beak) {
        const sheath = smooth((u - (p.face === 'bill' ? 0.755 : 0.714) + 0.05 * v) * 9.2);
        const striae = sin(u * 186 + 21 * v + 1.5 * cos(v * 14));
        col.lerp(new Color(0x47382a), sheath * 0.71).multiplyScalar(1 + sheath * striae * 0.181);
      }
      if (hunterJaw) {
        const throat = bell((v + 0.16 + u * 0.155) / 0.114);
        col.lerp(bone, throat * 0.19 * (1 - mottling));
        col.lerp(accent, 0.24 * bell((u - 0.399) / 0.18) * smooth((v - 0.25) * 7));
      }
      const socket = bell((u - 0.27) / 0.105) * bell((v - 0.192) / 0.108);
      const temple = bell((u - 0.111) / 0.063) * bell((v - 0.158) / 0.159);
      const flecks = cos(69 * u + 14 * v + 2 * sin(17 * v)) * sin(49 * v + 4 * u);
      return col.multiplyScalar(
        (1 - 0.48 * socket - 0.26 * temple) * (0.81 + 0.33 * cloud + 0.179 * flecks),
      );
    }
    const phase = 8 * a + 2.8 * c + 1.28 * sin(a * 4 + 3 * b) + 0.6 * cos(12 * b + sin(7 * c));
    const back = smooth((up + 0.33 + 0.129 * sin(6 * a)) / 1.027);
    const spot = cos(11 * a + sin(4 * b)) * sin(9 * b + sin(6 * c) + 1.4 * a);
    let pattern = 0;
    switch (p.markings) {
      case 'rosettes':
        pattern = bell((abs(spot) - 0.576) / 0.199) * 0.71 + 0.25 * back;
        break;
      case 'stripe':
        pattern = bell((up - 0.084 - 0.12 * sin(2 * a)) / 0.211) + 0.42 * back;
        break;
      case 'bars':
        pattern = smooth(0.34 + 0.931 * cos(phase) + 0.35 * spot);
        break;
      case 'saddle':
        pattern = smooth(0.47 + 0.926 * sin(phase * 0.55) + 0.42 * spot);
        break;
      case 'dapple':
        pattern = 0.311 + 0.67 * smooth(2 * spot) + 0.118 * cos(phase);
        break;
    }
    col.lerp(dark, Math.min(1, pattern * (0.24 + 0.731 * back) + 0.22 * back));
    // Broken flank bands follow the moving surface, not world position.
    const rail = up - 0.047 - 0.063 * sin(3 * a) - 0.052 * sin(5 * b + 3 * c);
    const fleck = sin(17 * a + 4 * b + cos(15 * c)) * cos(13 * b - 6 * a);
    const bars = p.markings === 'bars' || p.markings === 'stripe';
    col.lerp(
      belly,
      (bars ? 0.68 : 0.32) *
        bell(rail / (bars ? 0.132 : 0.17)) *
        smooth(0.82 + 0.58 * fleck - 0.44 * pattern),
    );
    col.lerp(accent, 0.49 * bell((rail - 0.21) / 0.114) * smooth(0.1 + 1.82 * fleck));
    col.lerp(dark, 0.64 * bell((rail + 0.135) / 0.093) * smooth(0.74 + 0.56 * spot));
    col.lerp(belly, 0.877 * smooth((-up - 0.266 + 0.085 * sin(a * 15 + b)) / 0.576));
    return col.multiplyScalar(0.82 + 0.31 * cloud + 0.102 * sin(a * 24 + b * 6) * cos(21 * b + c));
  }
  return { frequency, paint, cheek: face.cheek };
}

export function kneeBend(p: Profile, front: boolean) {
  const pillar = p.face === 'box' || p.face === 'peg';
  return front ? (pillar ? -0.034 : -0.104) : p.arm ? 0.218 : pillar ? 0.055 : 0.136;
}
function legs(loft: Loft, oval: Oval, p: Profile, socket: Socket, front: boolean) {
  const [x, y, spread, r] = socket;
  const biped = Boolean(p.arm),
    pillar = p.face === 'box' || p.face === 'peg';
  for (const side of sides) {
    const z = spread * side;
    const joint = (front ? 'front' : 'back') + side;
    const knee = joint + 'Knee',
      foot = joint + 'Foot';
    const bend = kneeBend(p, front);
    const heel = pillar ? 0 : biped ? -0.124 : front ? 0.059 : -0.068;
    const row = (
      u: number,
      v: number,
      radius: number,
      width: number,
      angle: number,
      lateral = 1,
    ): Row => [x + u * y, v * y, radius * r, width * r, lateral * z, angle];
    loft(
      [
        row(-0.027, 1.24, 0.283, 0.131, -87, 0.607),
        row(-0.029, 1.124, 0.807, 0.647, -84, 0.841),
        row(-0.023, 1, 1.034, 0.838, -82),
        row(bend * 0.319, 0.846, 0.968, 0.771, biped ? -67 : -86),
        row(bend * 0.816, 0.697, 0.749, 0.584, biped ? -71 : -89),
        row(bend, 0.601, biped ? 0.429 : 0.493, 0.431, -91),
        row(bend * 0.69 + heel * 0.31, 0.491, biped ? 0.431 : 0.482, 0.394, biped ? -126 : -98),
        row(heel * 0.771 + bend * 0.229, 0.351, biped ? 0.32 : 0.372, 0.311, biped ? -127 : -98),
        row(heel, 0.254, biped ? 0.25 : 0.41, biped ? 0.232 : 0.386, -97),
        row(
          heel * 0.83,
          p.face === 'long' ? 0.192 : 0.172,
          biped ? 0.199 : 0.389,
          biped ? 0.199 : 0.363,
          pillar ? -90 : -73,
        ),
        row(
          0,
          p.face === 'long' ? 0.082 : 0.066,
          biped ? 0.234 : 0.381,
          biped ? 0.267 : 0.351,
          -75,
        ),
        row(0.008, p.face === 'long' ? 0.051 : 0.04, 0.221, 0.26, -83),
      ],
      'limb',
      (_, t) =>
        t < 3
          ? ['hips', joint, smooth(t / 3)]
          : t < 7
            ? [joint, knee, smooth((t - 4.05) / 1.93)]
            : [knee, foot, smooth((t - 8.63) / 1.74)],
      26,
      5,
    );
    const pad = y * (biped ? 0.043 : 0.062);
    oval(
      x + y * 0.024,
      pad,
      z,
      r * (biped ? 0.347 : 0.538),
      pad * 0.996,
      r * (biped ? 0.324 : 0.45),
      'limb',
      foot,
      0,
      16,
    );
    if (!biped)
      loft(
        [
          row(0, 0.165, 0.362, 0.337, -89),
          row(0.016, 0.089, 0.461, 0.429, -81),
          row(0.026, 0.032, 0.478, 0.42, -87),
          row(0.027, 0.003, 0.393, 0.373, -90),
        ],
        'limb',
        foot,
        18,
        2,
      );
    const reach = (biped ? 0.229 : pillar ? 0.097 : 0.128) * y;
    const toes = pillar && front ? 1 : 3;
    for (let i = 0; i < toes; i++) {
      const k = i - (toes - 1) / 2,
        dz = k * r * (biped ? 0.422 : 0.281);
      const length = reach * (1 - 0.19 * abs(k));
      const tip = x + length;
      const radius = pad * 0.624;
      loft(
        [
          [x, pad, pad * 0.779, r * 0.187, z + dz * 0.26],
          [x + length * 0.4, pad * 0.81, pad * 0.756, r * 0.184, z + dz * 0.561],
          [tip - 0.15 * length, pad * 0.666, radius, r * 0.143, z + dz * 0.936],
          [tip, pad * 0.63, pad * 0.487, r * 0.115, z + dz],
        ],
        'limb',
        foot,
        10,
        3,
      );
      if (!pillar || !front)
        loft(
          [
            [tip - 0.147 * length, pad * 0.732, radius * 0.829, r * 0.136, z + dz],
            [tip + 0.054 * length, pad * 0.709, radius * 0.746, r * 0.117, z + dz * 1.04],
            [
              tip + (biped ? 0.294 : 0.194) * length,
              pad * (biped ? 0.117 : 0.288),
              radius * (biped ? 0.031 : 0.379),
              r * (biped ? 0.012 : 0.092),
              z + dz * 1.135,
            ],
          ],
          horn,
          foot,
          9,
          3,
        );
    }
  }
}
function hands(loft: Loft, p: Profile, id: string) {
  const [x, y, spread, r] = p.shoulder,
    L = p.arm!;
  for (const side of sides) {
    const arm = 'arm' + side,
      z = side * spread;
    const row = (u: number, v: number, size: number, angle: number): Row => [
      x + L * u,
      y - v * L,
      r * size,
      r * size * 0.847,
      z,
      angle,
    ];
    loft(
      [
        row(-0.031, -0.267, 0.285, -89),
        row(-0.026, 0, 0.977, -106),
        row(-0.091, 0.241, 0.87, -113),
        row(-0.198, 0.426, 0.604, -85),
        row(-0.041, 0.579, 0.541, -47),
        row(0.21, 0.707, 0.329, -34),
        row(0.278, 0.829, 0.452, -66),
        row(0.29, 0.88, 0.371, -74),
      ],
      'limb',
      arm,
      18,
      5,
    );
    const count = id === 'tyrannosaurus' ? 2 : id === 'plateosaurus' ? 5 : 3;
    for (let i = 0; i < count; i++) {
      const dx = (i - (count - 1) / 2) * r * 0.29,
        thumb = i === 0 && id === 'plateosaurus';
      const a = x + 0.289 * L + dx,
        b = y - 0.865 * L + abs(dx) * 0.22;
      loft(
        [
          [a, b + 0.043 * L, r * 0.172, r * 0.159, z, -79],
          [a + 0.017 * L, b - 0.061 * L, r * 0.155, r * 0.132, z * 0.969, -71],
          [a + 0.059 * L, b - 0.084 * L, r * 0.089, r * 0.076, z * 0.947, -25],
        ],
        'limb',
        arm,
        8,
        2,
      );
      loft(
        [
          [a + 0.028 * L, b - 0.069 * L, r * 0.133, r * 0.114, z * 0.958, -43],
          [a + 0.083 * L, b - 0.11 * L, r * 0.092, r * 0.086, z * 0.903, -21],
          [a + 0.15 * L, b - (thumb ? 0.019 : 0.084) * L, r * 0.009, r * 0.007, z * 0.81, 37],
        ],
        horn,
        arm,
        9,
        3,
      );
    }
  }
}

// Interpolate the back under every plate. All attachments inherit the
// adjacent spine weights so tail weapons stay connected during a turn.
function armor(id: string, p: Profile, loft: Loft, bind: (x: number) => Weights) {
  const back = (x: number) => {
    const j = p.spine.findIndex((r) => r[0] >= x);
    const a = p.spine[j - 1],
      b = p.spine[j],
      t = (x - a[0]) / (b[0] - a[0]);
    return [1, 2, 3].map((i) => a[i]! + (b[i]! - a[i]!) * t);
  };
  if (id === 'postosuchus') {
    // Paired keeled shields follow the narrowing vertebral column.
    for (let i = 0; i < 28; i++) {
      const x = -2.188 + 0.131 * i,
        [y, h, w] = back(x);
      for (const side of sides) {
        const z = side * w * 0.279,
          t = y + h * 0.924,
          r = Math.min(0.069, h * 0.34);
        loft(
          [
            [x - 0.081, t, r * 0.23, w * 0.109, z],
            [x - 0.04, t + r * 0.53, r * 0.79, w * 0.249, z],
            [x + 0.026, t + r * 0.27, r * 0.671, w * 0.238, z],
            [x + 0.065, t, r * 0.29, w * 0.166, z],
          ],
          'brow',
          bind,
          10,
          3,
        );
      }
    }
  }
  if (id === 'stegosaurus') {
    for (let i = 0; i < 17; i++) {
      const x = -3.966 + 0.399 * i;
      const [y, h] = back(x);
      const size = (0.202 + 1.108 * bell((x + 0.23) / 1.82)) * (1 + 0.083 * cos(i * 2.5));
      const base = y + h * 0.792,
        z = (i % 2 ? 1 : -1) * h * 0.142;
      loft(
        [
          [x, base, 0.196 * size, 0.089 * size, z, 90],
          [x - 0.037 * size, base + 0.266 * size, 0.292 * size, 0.081 * size, z * 1.177, 94],
          [x - 0.082 * size, base + 0.537 * size, 0.273 * size, 0.061 * size, z * 1.318, 96],
          [x - 0.118 * size, base + 0.851 * size, 0.118 * size, 0.031 * size, z * 1.418, 96],
          [
            x - (0.163 - 0.105 * sin(i * 0.58)) * size,
            base + size,
            0.014 * size,
            0.008 * size,
            z * 1.499,
            101,
          ],
        ],
        'brow',
        bind(x),
        20,
        5,
      );
    }
    for (const side of sides)
      for (const x of [-4.44, -4.858]) {
        const y = back(x)[0];
        loft(
          [
            [x, y, 0.096, 0.092, side * 0.026, 151],
            [x - 0.117, y + 0.09, 0.081, 0.071, side * 0.201, 141],
            [x - 0.374, y + 0.174, 0.005, 0.005, side * 0.843, 138],
          ],
          'crest',
          bind(x),
          12,
          4,
        );
      }
  }
  if (id === 'ankylosaurus') {
    for (let i = 0; i < 16; i++) {
      const x = -2.831 + i * 0.337;
      const [y, h, w] = back(x);
      for (let j = -3; j <= 3; j++) {
        const a = j * 0.428,
          side = sin(a),
          u = x + 0.058 * (j % 2),
          z = w * side;
        const v = y + cos(a) * h,
          size = Math.min(0.264, h * 0.433) * (0.935 + 0.084 * cos(i * 13 + j * j));
        const spike = abs(j) === 3;
        loft(
          [
            [u + 0.031, v - h * 0.209, size * 0.667, w * 0.186, z * 0.807, 90],
            [u, v - h * 0.067, size * 0.813, w * 0.205, z * 0.928, 91],
            [u - 0.039, v + 0.011, size * 0.669, w * 0.15, z * 1.008, 99],
            [
              u - 0.092,
              v + size * 0.382,
              size * 0.292,
              w * 0.091,
              z * (spike ? 1.146 : 1.046),
              116,
            ],
            [u - 0.164, v + size * 0.515, 0.009, 0.01, z * (spike ? 1.271 : 1.069), 128],
          ],
          spike ? 'crest' : 'brow',
          bind(x),
          14,
          3,
        );
      }
    }
    loft(
      [
        [-4.67, 0.772, 0.079, 0.175],
        [-4.499, 0.77, 0.19, 0.391],
        [-4.198, 0.76, 0.214, 0.469],
        [-3.942, 0.755, 0.166, 0.285],
        [-3.809, 0.749, 0.114, 0.102],
      ],
      'brow',
      'tail6',
      22,
      4,
    );
  }
  if (
    id === 'brachiosaurus' ||
    id === 'plateosaurus' ||
    id === 'edmontosaurus' ||
    id === 'parasaurolophus'
  ) {
    const n = id === 'brachiosaurus' ? 44 : 36;
    const start = p.spine[3][0],
      end = p.head[0] * 0.941;
    for (let j = 0; j < n; j++) {
      const x = start + ((end - start) * j) / n,
        [y, h] = back(x);
      const r = Math.min(h * 0.122, ((end - start) / n) * 0.56);
      const base = y + h * 1.012;
      loft(
        [
          [x, base, r, r * 0.62, 0, 90],
          [x - r * 0.16, base + r * 0.694, r * 0.81, r * 0.421, 0, 105],
          [x - r * 0.54, base + r * 1.28, r * 0.082, r * 0.046, 0, 122],
        ],
        'lid',
        bind(x),
        8,
        3,
      );
    }
  }
  if (id === 'diplodocus') {
    for (let i = 0; i < 48; i++) {
      const x = -7.91 + i * 0.334,
        [y, h] = back(x),
        v = y + h * 0.959,
        r = Math.min(0.126, h * 0.411);
      loft(
        [
          [x, v, r * 0.57, r * 0.36, 0, 90],
          [x - r * 0.21, v + r * 0.661, r * 0.406, r * 0.242, 0, 109],
          [x - r * 0.97, v + r * 1.49, 0.003, 0.004, 0, 131],
        ],
        'brow',
        bind(x),
        7,
        2,
      );
    }
  }
}
export function dinosaur(spec: FaunaSpeciesConfig) {
  if (spec.id === 'pterosaur') return flyingReptile();
  if (!spec.isDinosaur && waterAnimal(spec)) return freshwater(spec);
  if (spec.id === 'allosaurus') return sculpt();
  const p = anatomy[spec.id],
    face = facialPlan(p, spec.id);
  const { finish, joint } = boneTree();
  const [hx, hy] = p.hip;
  const [sx, sy] = p.shoulder;
  const [nx, ny] = p.head;
  joint('hips', '', hx, hy);
  joint('chest', 'hips', sx * 0.278, hy);
  joint('neck', 'chest', sx, sy);
  joint('head', 'neck', nx, ny);
  joint('jaw', 'head', ...face.pos(0.144, -0.141));
  for (let j = 1; j <= 6; j++) {
    const [x, y] = p.spine[7 - j];
    joint('tail' + j, j === 1 ? 'hips' : 'tail' + (j - 1), x, y);
  }
  for (const side of sides) {
    joint('eye' + side, 'head', ...face.eyePos);
    if (p.arm) joint('arm' + side, 'chest', sx, sy, side * p.shoulder[2]);
    for (const front of [false, true]) {
      if (front && p.arm) continue;
      const [x, y, d] = front ? p.shoulder : p.hip;
      const k = (front ? 'front' : 'back') + side;
      joint(k, 'hips', x, y, d * side);
      joint(k + 'Knee', 'hips', x + kneeBend(p, front) * y, y * 0.601, d * side);
      joint(k + 'Foot', 'hips', x, y * 0.061, d * side);
    }
  }
  function bind(x: number): Weights {
    if (x > sx + 0.554 * (nx - sx))
      return ['neck', 'head', smooth((x - sx - 0.554 * (nx - sx)) / (0.449 * (nx - sx)))];
    if (x > sx * 0.774)
      return ['chest', 'neck', smooth((x - 0.774 * sx) / (0.227 * sx + 0.265 * (nx - sx)))];
    if (x >= 0) return ['hips', 'chest', smooth(x / (sx * 0.773))];
    for (let i = 0; i < 6; i++) {
      const a = p.spine[7 - i][0],
        b = p.spine[6 - i][0];
      if (x >= b) return [i ? 'tail' + i : 'hips', 'tail' + (i + 1), smooth((x - a) / (b - a))];
    }
    return 'tail6';
  }
  const { loft, oval, jaws, cornea, finish: build } = surface(finish(), pigments(spec, p, face));
  loft(p.spine, 'hide', bind, 40, 8);
  face.sculptHead(loft, oval, jaws, cornea, spec.id);
  legs(loft, oval, p, p.hip, false);
  if (p.arm) hands(loft, p, spec.id);
  else legs(loft, oval, p, p.shoulder, true);
  if (spec.id === 'spinosaurus') {
    // Separate neural spines join a continuous membrane, bound to the same
    // vertebrae as the torso. Its lower edge stays inside the trunk.
    const sail = [
      [-2.26, 2.59, 2.81],
      [-1.72, 2.65, 3.15],
      [-1.13, 2.65, 3.92],
      [-0.47, 2.65, 4.568],
      [0.16, 2.65, 4.67],
      [0.86, 2.62, 4.33],
      [1.35, 2.53, 4.426],
      [1.91, 2.47, 4.31],
      [2.35, 2.49, 3.55],
      [2.72, 2.61, 2.775],
    ];
    loft(
      sail.map(([x, b, t]) => [x, (b + t) * 0.5, (t - b) * 0.5, 0.098]),
      'brow',
      bind,
      24,
      7,
    );
    for (let i = 0; i < sail.length - 1; i++)
      for (const t of [0, 0.5]) {
        const [x, b, top] = sail[i].map((v, j) => v + (sail[i + 1][j] - v) * t);
        if (top - b < 0.45) continue;
        loft(
          [
            [x, b, 0.073, 0.13, 0, 90],
            [x, (b + top) / 2, 0.048, 0.116, 0, 90],
            [x, top - 0.064, 0.011, 0.032, 0, 90],
          ],
          'brow',
          bind,
          10,
          4,
        );
      }
  }
  armor(spec.id, p, loft, bind);
  return build();
}
