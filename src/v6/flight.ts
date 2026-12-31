import { Color, MathUtils } from 'three';
import { boneTree, sides, type Motion, type Rig } from './motion';
import { surface, type Row, type Weights, type Tint } from './sculpt';

const { sin, cos, abs, PI } = Math;
export const wingSpan = 4.32;
export const flightHead = 0.541;
// Rhamphorhynchus. Span stations run outwards from each shoulder.
// The membrane, leading spar and free digits share the same joint weights.
export function flyingReptile() {
  const { joint, finish } = boneTree();
  joint('hips', '', 0, 0);
  joint('chest', 'hips', 0.18, 0.038);
  joint('neck', 'chest', 0.41, 0.082);
  joint('head', 'neck', 0.618, 0.045);
  joint('jaw', 'head', 0.701, -0.016);
  for (let i = 1; i <= 6; i++)
    joint('tail' + i, i === 1 ? 'hips' : 'tail' + (i - 1), -0.146 * i, -0.043);
  for (const side of sides) {
    joint('eye' + side, 'head', 0.749, 0.065, 0.087 * side);
    joint('wing' + side, 'chest', 0.308, 0.066, 0.09 * side);
    joint('elbow' + side, 'wing' + side, 0.194, 0.127, 0.482 * side);
    joint('wrist' + side, 'elbow' + side, 0.447, 0.149, 0.93 * side);
    joint('finger' + side, 'wrist' + side, 0.21, 0.123, 1.55 * side);
  }
  const dark = new Color(0x2e2420),
    cream = new Color(0xe3c188);
  function paint(t: Tint, x: number, y: number, z: number, up: number) {
    if (typeof t === 'number') return new Color(t);
    const noise = sin(x * 51 + z * 14 + cos(y * 63)) * 0.086 + sin(z * 37 + y * 42) * 0.061;
    if (t === 'wing') {
      const edge = MathUtils.smoothstep(x, 1.42, 2.04);
      const bars = MathUtils.smoothstep(sin(15 * x + z * 4 + sin(x * 5)), 0.13, 0.84);
      return new Color(0xa55a38)
        .lerp(cream, 0.41 - 0.22 * up + noise)
        .lerp(dark, edge * 0.8 + 0.29 * bars);
    }
    if (t === 'crest')
      return new Color(0xb94922).lerp(dark, MathUtils.smoothstep(abs(y + 0.043), 0.045, 0.094));
    if (t === 'mandible' || t === 'muzzle') return new Color(0x93582c).lerp(cream, 0.47 + noise);
    if (t === 'skull')
      return new Color(0xb36930)
        .lerp(dark, 0.94 * Math.exp(-((y - 0.055) ** 2) / 0.00096))
        .lerp(cream, MathUtils.smoothstep(x, 0.83, 1.136) * 0.76);
    return new Color(0x634735)
      .lerp(cream, MathUtils.smoothstep(-up + noise, -0.42, 0.74))
      .multiplyScalar(0.85 + noise);
  }
  const {
    loft,
    oval,
    cornea,
    finish: build,
  } = surface(finish(), { frequency: 5, paint, cheek: () => 0 });
  function bind(x: number): Weights {
    if (x > 0.38) return ['neck', 'head', MathUtils.smoothstep(x, 0.445, 0.667)];
    if (x >= 0) return ['hips', 'chest', MathUtils.smoothstep(x, 0, 0.27)];
    const u = -x / 0.146,
      i = Math.floor(u);
    return i >= 6 ? 'tail6' : [i ? 'tail' + i : 'hips', 'tail' + (i + 1), u - i];
  }
  loft(
    [
      [-1.041, -0.043, 0.002, 0.002],
      [-0.82, -0.043, 0.009, 0.009],
      [-0.351, -0.04, 0.017, 0.015],
      [-0.133, -0.032, 0.038, 0.039],
      [0, 0, 0.101, 0.106],
      [0.18, 0.023, 0.147, 0.156],
      [0.308, 0.037, 0.148, 0.147],
      [0.426, 0.069, 0.088, 0.082],
      [0.52, 0.08, 0.067, 0.067],
      [0.621, 0.048, 0.063, 0.068],
      [0.711, 0.044, 0.056, 0.055],
    ],
    'hide',
    bind,
    28,
    6,
  );
  loft(
    [
      [-1.041, -0.043, 0.003, 0.002],
      [-0.978, -0.043, 0.05, 0.005],
      [-0.893, -0.043, 0.09, 0.009],
      [-0.8, -0.043, 0.048, 0.006],
      [-0.706, -0.043, 0.007, 0.004],
    ],
    'crest',
    bind,
    18,
    5,
  );
  // Low swept crown from the project reference sheet.
  loft(
    [
      [0.465, 0.198, 0.002, 0.003],
      [0.565, 0.161, 0.021, 0.014],
      [0.667, 0.126, 0.042, 0.027],
      [0.74, 0.127, 0.023, 0.029],
    ],
    'crest',
    'head',
    12,
    4,
  );
  loft(
    [
      [0.59, 0.046, 0.038, 0.045],
      [0.684, 0.059, 0.084, 0.086],
      [0.755, 0.056, 0.082, 0.088],
      [0.834, 0.043, 0.061, 0.059],
      [0.924, 0.016, 0.036, 0.031],
      [1.066, -0.012, 0.019, 0.016],
      [1.159, -0.009, 0.002, 0.002],
    ],
    'skull',
    'head',
    44,
    6,
  );
  loft(
    [
      [0.672, -0.009, 0.028, 0.069],
      [0.743, -0.038, 0.038, 0.079],
      [0.831, -0.054, 0.027, 0.054],
      [0.979, -0.064, 0.014, 0.023],
      [1.129, -0.049, 0.002, 0.002],
    ],
    'mandible',
    'jaw',
    30,
    5,
  );
  for (const side of sides) {
    const eye = 'eye' + side;
    oval(0.749, 0.065, 0.084 * side, 0.041, 0.033, 0.019, 0x29180c, eye);
    cornea(0.75, 0.065, side * 0.113, 0.026, 0xb98536, eye, 0.247);
    for (const sign of sides) {
      const lid: Row[] = [];
      for (let i = 0; i <= 12; i++) {
        const t = i / 12,
          q = sin(t * PI);
        lid.push([
          0.709 + t * 0.079,
          0.066 + sign * 0.021 * q - 0.005 * t,
          0.004 + 0.006 * q,
          0.013,
          side * (0.077 + 0.021 * q),
        ]);
      }
      loft(lid, 'limb', [eye, 'head', 0.34], 10, 2);
    }
    loft(
      [
        [0.681, 0.084, 0.006, 0.008, 0.069 * side],
        [0.727, 0.098, 0.013, 0.016, 0.085 * side],
        [0.763, 0.092, 0.012, 0.013, 0.092 * side],
        [0.809, 0.079, 0.006, 0.009, 0.07 * side],
      ],
      'muzzle',
      'head',
      12,
      3,
    );
    oval(0.889, 0.034, 0.041 * side, 0.023, 0.008, 0.007, 0x251b12, 'head', -19);
    for (let i = 0; i < 8; i++) {
      const x = 0.819 + i * 0.032,
        z = side * (0.042 - 0.004 * i),
        y = -0.022 - 0.002 * i;
      const r = 0.03 + 0.017 * sin(i * 0.46);
      for (const lower of [false, true]) {
        const base = lower ? -0.056 : y,
          dy = lower ? r * 0.68 : -r;
        const dx = x + (lower ? -0.009 : 0);
        loft(
          [
            [dx, base, 0.007, 0.006, z, lower ? 63 : -63],
            [dx + 0.024, base + dy, 0.0007, 0.0007, z, lower ? 51 : -51],
          ],
          0xdfc99e,
          lower ? 'jaw' : 'head',
          6,
          2,
        );
      }
    }
    loft(
      [
        [-0.243, -0.083, 0.012, 0.012, 0.293 * side],
        [-0.145, -0.104, 0.029, 0.026, 0.272 * side],
        [-0.096, -0.047, 0.031, 0.039, 0.195 * side],
        [-0.023, -0.023, 0.052, 0.039, 0.116 * side],
        [0.038, 0, 0.039, 0.034, 0.078 * side],
      ],
      'limb',
      'hips',
      14,
      4,
    );
    for (let i = -1; i <= 1; i++)
      loft(
        [
          [-0.286, -0.072, 0.001, 0.001, (0.283 + i * 0.021) * side],
          [-0.251, -0.088, 0.008, 0.008, (0.292 + i * 0.009) * side],
          [-0.193, -0.088, 0.009, 0.009, 0.272 * side],
        ],
        'limb',
        'hips',
        7,
        2,
      );
    const span = (d: number): Weights => {
      if (d < 0.228) return ['chest', 'wing' + side, MathUtils.smoothstep(d, 0.062, 0.228)];
      if (d < 0.68) return ['wing' + side, 'elbow' + side, MathUtils.smoothstep(d, 0.325, 0.635)];
      if (d < 1.26) return ['elbow' + side, 'wrist' + side, MathUtils.smoothstep(d, 0.79, 1.094)];
      return ['wrist' + side, 'finger' + side, MathUtils.smoothstep(d, 1.28, 1.78)];
    };
    // Span, height, leading and trailing edges, spar radius.
    const sections = [
      [0.065, 0.024, 0.373, -0.125, 0.077],
      [0.223, 0.073, 0.341, -0.199, 0.062],
      [0.478, 0.109, 0.232, -0.192, 0.048],
      [0.711, 0.14, 0.333, -0.145, 0.038],
      [0.932, 0.151, 0.473, -0.129, 0.037],
      [1.18, 0.165, 0.391, -0.125, 0.025],
      [1.527, 0.141, 0.249, -0.146, 0.018],
      [1.846, 0.086, 0.069, -0.198, 0.013],
      [2.064, 0.021, -0.138, -0.247, 0.008],
      [wingSpan / 2, -0.023, -0.272, -0.277, 0.002],
    ];
    const membrane: Row[] = [],
      spar: Row[] = [];
    for (const [d, y, front, rear, r] of sections) {
      membrane.push([
        d,
        y,
        (front - rear) * 0.063,
        (front - rear) * 0.5,
        -side * (front + rear) * 0.5,
      ]);
      spar.push([d, y, r, r * 1.14, -side * (front - 0.58 * r)]);
    }
    loft(membrane, 'wing', span, 32, 7, side);
    loft(spar, 'limb', span, 18, 5, side);
    for (let i = -1; i <= 1; i++) {
      const d = side * (0.926 + 0.022 * i);
      loft(
        [
          [0.41, 0.154, 0.014, 0.012, d],
          [0.484, 0.18, 0.009, 0.009, d],
          [0.509, 0.173, 0.007, 0.006, d + side * 0.01 * i],
          [0.521, 0.147, 0.001, 0.001, d + side * 0.016 * i],
        ],
        'limb',
        'wrist' + side,
        8,
        3,
      );
    }
  }
  return build();
}

export function fly(rig: Rig, m: Motion) {
  const b = rig.nodes,
    t = m.time,
    { sleep, watch, feed, run } = m.weights;
  m.contacts.length = 0;
  const beat = t * 6.34,
    amplitude = (0.31 + 0.12 * run) * (1 - 0.92 * watch) * (1 - sleep);
  b.hips.position.y = 0.044 * amplitude * cos(beat);
  b.chest.rotation.set(0, 0.019 * sin(t), 0.026 * cos(beat) * amplitude);
  b.neck.rotation.set(0, 0.064 * sin(1.5 * t), -0.31 * feed + 0.044 * cos(t) - 0.14 * sleep);
  b.head.rotation.set(0.052 * cos(t * 1.7), 0.126 * sin(t), -0.109 + 0.051 * sin(t * 1.8));
  b.jaw.rotation.z = -0.02 - 0.19 * feed;
  for (let i = 1; i <= 6; i++)
    b['tail' + i].rotation.set(0, 0.016 * sin(t * 2 - i * 0.24), 0.012 * cos(beat - i * 0.22));
  for (const side of sides) {
    b['eye' + side].scale.y = Math.max(0.016, (1 - sleep) * Math.min(1, abs((t % 4) - 2) * 10));
    b['wing' + side].rotation.set(
      -side * (0.092 + amplitude * sin(beat)),
      side * (-0.13 * sleep),
      amplitude * 0.211 * cos(beat),
    );
    b['elbow' + side].rotation.set(
      -side * 0.31 * amplitude * sin(beat - 0.74),
      side * (0.079 * cos(beat) * amplitude + 0.92 * sleep),
      0,
    );
    b['wrist' + side].rotation.set(
      -side * 0.53 * amplitude * sin(beat - 1.57),
      -side * (0.058 + 1.94 * sleep),
      -0.29 * amplitude * cos(beat),
    );
    b['finger' + side].rotation.set(
      -side * 0.26 * amplitude * sin(beat - 2.06),
      -side * 0.3 * sleep,
      0,
    );
  }
}
