import { Color, MathUtils } from 'three';
import type { FaunaSpeciesConfig } from '../data/types';
import { boneTree, sides, type Motion, type Rig } from './motion';
import { surface, type Row, type Tint, type Weights } from './sculpt';

const { sin, cos, abs, PI } = Math;
export const waterAnimal = (s: FaunaSpeciesConfig) =>
  s.locomotion === 'aquatic' || s.locomotion === 'semiaquatic';
export const hasDetail = (s: FaunaSpeciesConfig) =>
  s.isDinosaur || waterAnimal(s) || s.id === 'postosuchus' || s.id === 'pterosaur';
export { immersion } from '../fauna/steering';
export function tailFraction(s: FaunaSpeciesConfig) {
  return s.id === 'leptocleidus' ? 0.277 : s.id === 'proganochelys' ? 0.425 : 0.47;
}
export function snoutLength(s: FaunaSpeciesConfig) {
  return (
    s.bodyLengthM *
    (s.id === 'proganochelys'
      ? 0.141
      : s.id === 'leptocleidus'
        ? 0.142
        : s.id === 'phytosaur'
          ? 0.298
          : s.id === 'deinosuchus'
            ? 0.218
            : 0.203)
  );
}

// Longitudinal stations are fractions of total length. Depth and breadth
// are in body heights, so the river reptiles retain distinct proportions.
export function freshwater(s: FaunaSpeciesConfig) {
  const H = s.bodyHeightM,
    L = s.bodyLengthM;
  const turtle = s.id === 'proganochelys',
    plesio = s.id === 'leptocleidus',
    broad = s.id === 'deinosuchus',
    long = s.id === 'phytosaur';
  const tail = tailFraction(s);
  const shoulder = plesio ? 0.243 : turtle ? 0.306 : long ? 0.18 : 0.222;
  const length = snoutLength(s),
    x0 = (1 - tail) * L - length,
    y0 = H * (plesio ? 0.777 : turtle ? 0.52 : 0.584);
  const { joint, finish } = boneTree();
  const hip = H * (plesio ? 0.51 : 0.45);
  joint('hips', '', 0, hip);
  joint('chest', 'hips', 0.11 * L, hip);
  joint('neck', 'chest', shoulder * L, hip);
  if (plesio) joint('midNeck', 'neck', 0.416 * L, 0.674 * H);
  joint('head', plesio ? 'midNeck' : 'neck', x0, y0);
  joint('jaw', 'head', x0 + length * 0.126, y0 - 0.064 * H);
  const stations: Row[] = plesio
    ? [
        [-tail, 0.46, 0.004, 0.004],
        [-0.233, 0.464, 0.047, 0.039],
        [-0.17, 0.485, 0.099, 0.096],
        [-0.081, 0.51, 0.197, 0.259],
        [0.02, 0.518, 0.294, 0.413],
        [0.115, 0.515, 0.284, 0.498],
        [0.198, 0.502, 0.267, 0.363],
        [0.259, 0.498, 0.195, 0.252],
        [0.3, 0.54, 0.14, 0.152],
        [0.369, 0.613, 0.107, 0.111],
        [0.437, 0.683, 0.093, 0.104],
        [0.487, 0.736, 0.09, 0.091],
        [0.538, 0.767, 0.094, 0.092],
        [0.584, 0.775, 0.099, 0.103],
        [0.612, 0.777, 0.061, 0.064],
      ]
    : turtle
      ? [
          [-tail, 0.31, 0.008, 0.012],
          [-0.397, 0.323, 0.071, 0.084],
          [-0.36, 0.336, 0.088, 0.089],
          [-0.306, 0.348, 0.061, 0.054],
          [-0.212, 0.359, 0.084, 0.078],
          [-0.101, 0.408, 0.118, 0.154],
          [0, 0.45, 0.205, 0.314],
          [0.136, 0.45, 0.259, 0.54],
          [0.278, 0.439, 0.218, 0.453],
          [0.342, 0.44, 0.161, 0.196],
          [0.399, 0.507, 0.149, 0.159],
          [0.475, 0.55, 0.104, 0.102],
        ]
      : [
          [-tail, 0.24, 0.003, 0.004],
          [-0.414, 0.243, 0.093, 0.026],
          [-0.338, 0.284, 0.141, 0.06],
          [-0.261, 0.312, 0.168, 0.097],
          [-0.172, 0.346, 0.202, 0.169],
          [-0.08, 0.404, 0.245, 0.247],
          [0, 0.45, 0.286, 0.371],
          [0.105, 0.471, 0.319, 0.471],
          [0.181, 0.462, 0.293, 0.419],
          [0.227, 0.481, 0.266, 0.332],
          [0.269, 0.545, 0.217, 0.273],
          [0.311, 0.574, 0.193, 0.242],
          [0.35, 0.59, 0.105, 0.138],
        ];
  const spine: Row[] = stations.map(([x, y, h, w]) => {
    // A low broad trunk in Deinosuchus. Keep the narrow phytosaur neck
    // behind its high nasal mound, clear of the long rostrum.
    if (broad) return [x * L, (y - 0.026) * H, h * H * (x > 0.23 ? 1.21 : 1.054), w * H * 1.259];
    if (long)
      return [x * L * (x > 0 ? 0.79 : 1), y * H, h * H * (x < 0 ? 1.08 : 0.891), w * H * 0.821];
    return [x * L, y * H, h * H, w * H];
  });
  const step = (tail * L) / 7;
  for (let j = 1; j <= 6; j++)
    joint('tail' + j, j === 1 ? 'hips' : 'tail' + (j - 1), -step * j, hip);
  const bind = (x: number): Weights => {
    if (plesio && x > shoulder * L) {
      const u = x / L;
      return u < 0.416
        ? ['neck', 'midNeck', MathUtils.smoothstep(u, shoulder, 0.416)]
        : ['midNeck', 'head', MathUtils.smoothstep(u, 0.416, x0 / L)];
    }
    if (x > shoulder * L)
      return ['neck', 'head', Math.min(1, (x - shoulder * L) / (x0 - shoulder * L))];
    if (x > 0) return ['hips', 'chest', Math.min(1, x / (0.17 * L))];
    const f = -x / step,
      j = Math.floor(f);
    return j >= 6 ? 'tail6' : [j ? 'tail' + j : 'hips', 'tail' + (j + 1), f - j];
  };
  const eyeX = x0 + length * (turtle ? 0.55 : plesio ? 0.275 : 0.276),
    eyeY = y0 + H * (turtle ? 0.052 : plesio ? 0.046 : 0.132);
  for (const side of sides) {
    joint('eye' + side, 'head', eyeX, eyeY);
    for (const front of [false, true])
      joint(
        (front ? 'front' : 'back') + side,
        front ? 'chest' : 'hips',
        front ? shoulder * L : 0,
        hip,
        side * 0.239 * H,
      );
  }
  const base = new Color(s.colors.primary),
    light = new Color(s.colors.secondary),
    accent = new Color(s.colors.accent);
  const belly = light.clone().lerp(new Color(plesio ? 0xe7e5d1 : 0xcdb484), 0.62);
  function paint(t: Tint, x: number, y: number, z: number, up: number) {
    if (typeof t === 'number') return new Color(t);
    const a = x / H,
      b = y / H,
      c = abs(z) / H;
    const cloud =
      sin(a * 11 + b * 3 + cos(c * 17)) +
      cos(a * 21 - c * 9 + b * 15) * 0.62 +
      sin(c * 49 - a * 28) * 0.32;
    const band = MathUtils.smoothstep(cos(a * 12 + sin(c * 9 + 2 * b) + 0.68 * cloud), -0.15, 0.86);
    const skin = base.clone().lerp(light, 0.32 + 0.136 * cloud);
    if (t === 'shell') {
      // Stagger the costal shields alongside the central vertebral row.
      // The grooved borders are evaluated on one unbroken convex shell.
      const u = (x / L - 0.139) / 0.266,
        v = z / (H * 0.805);
      const line = Math.abs(v) * 2.68;
      const j = Math.floor(line + 0.5);
      const longitudinal = u * 2.77 + (j % 2) * 0.5;
      const dx = abs(longitudinal - Math.round(longitudinal));
      const seam = Math.max(dx, abs(line - j) * 0.92 + dx * 0.265);
      const edge = MathUtils.smoothstep(seam, 0.418, 0.517);
      const rim = MathUtils.smoothstep(u * u + v * v, 0.736, 0.916);
      return skin
        .lerp(accent, 0.66)
        .multiplyScalar((1 - 0.71 * edge) * (0.89 + 0.133 * cos(seam * 36) + 0.211 * cloud))
        .lerp(light, 0.54 * rim);
    }
    if (t === 'brow' || t === 'crest')
      return skin
        .lerp(accent, turtle ? 0.51 : 0.26)
        .multiplyScalar(0.79 + 0.27 * up + 0.118 * cloud);
    if (t === 'mandible') return skin.lerp(belly, 0.57 + 0.144 * cloud);
    if (t === 'limb') return skin.multiplyScalar(0.89 + 0.119 * cloud);
    if (t === 'skull') {
      const u = (x - x0) / length;
      const streak = Math.exp(-(((y - eyeY) / H + u * 0.121 - 0.036) ** 2) / 0.0029);
      return skin
        .lerp(accent, streak * 0.84)
        .lerp(belly, turtle ? MathUtils.smoothstep(u, 0.69, 0.94) * 0.65 : 0)
        .multiplyScalar(0.985 + 0.16 * cloud + 0.19 * up);
    }
    if (plesio) {
      const dapple = MathUtils.smoothstep(
        Math.sin(27 * a + cloud) * Math.cos(21 * c - 11 * b),
        0.26,
        0.884,
      );
      return base
        .clone()
        .lerp(accent, 0.82 * Math.max(0, up))
        .lerp(light, dapple * 0.607)
        .lerp(belly, MathUtils.smoothstep(-up - 0.113 * cloud, 0.13, 0.715));
    }
    if (long) skin.lerp(belly, 0.65 * Math.exp(-(((up - 0.06 + 0.098 * cloud) / 0.188) ** 2)));
    if (broad) skin.multiplyScalar(0.764 + 0.13 * cloud);
    return skin
      .multiplyScalar(1 - 0.55 * band + 0.095 * cloud)
      .lerp(belly, MathUtils.smoothstep(-up - 0.098 * cloud, 0.14, 0.99) * 0.9);
  }
  const {
    loft,
    oval,
    jaws,
    cornea,
    finish: build,
  } = surface(finish(), { frequency: (plesio ? 3.3 : 1.92) / H, paint, cheek: () => 0 });
  loft(spine, 'hide', bind, 40, 7);
  // A broad cranial table, upturned premaxilla and a separately hinged jaw.
  const width = H * (turtle ? 0.165 : plesio ? 0.128 : broad ? 0.462 : long ? 0.214 : 0.284);
  const noseWidth = long ? 0.172 : broad ? 0.945 : 0.549;
  const face = plesio
    ? [
        [-0.061, 0.086, -0.034, -0.102, 0.57],
        [0.142, 0.117, -0.062, -0.123, 0.94],
        [0.275, 0.124, -0.051, -0.116, 0.998],
        [0.426, 0.084, -0.059, -0.119, 0.858],
        [0.632, 0.057, -0.053, -0.125, 0.658],
        [0.822, 0.024, -0.051, -0.106, 0.463],
        [0.95, 0.017, -0.062, -0.098, 0.372],
        [1, -0.041, -0.062, -0.075, 0.142],
      ]
    : turtle
      ? [
          [0, 0.125, -0.054, -0.114, 0.65],
          [0.29, 0.148, -0.058, -0.133, 0.981],
          [0.63, 0.128, -0.041, -0.138, 0.924],
          [0.87, 0.091, -0.007, -0.079, 0.678],
          [0.967, 0.048, -0.032, -0.066, 0.445],
          [1, -0.041, -0.084, -0.086, 0.091],
        ]
      : [
          [-0.052, 0.109, -0.062, -0.128, 0.49],
          [0.021, 0.158, -0.071, -0.155, 0.781],
          [0.117, 0.164, -0.062, -0.158, 1],
          [0.265, 0.181, -0.078, -0.164, 0.968],
          [
            0.39,
            long ? 0.247 : broad ? 0.109 : 0.074,
            -0.082,
            -0.165,
            broad ? 0.906 : long ? 0.586 : 0.741,
          ],
          [
            0.498,
            long ? 0.042 : broad ? 0.083 : 0.046,
            -0.069,
            -0.151,
            long ? 0.289 : broad ? 0.843 : 0.668,
          ],
          [0.635, broad ? 0.071 : long ? 0.024 : 0.032, broad ? -0.097 : -0.061, -0.136, noseWidth],
          [
            0.778,
            long ? 0.026 : 0.046,
            broad ? -0.058 : -0.038,
            -0.115,
            noseWidth * (broad ? 1 : 0.91),
          ],
          [
            0.913,
            long ? 0.082 : broad ? 0.129 : 0.065,
            -0.067,
            -0.134,
            noseWidth * (long ? 1.62 : broad ? 1.044 : 1.023),
          ],
          [0.979, 0.04, -0.077, -0.114, noseWidth * (broad ? 0.79 : 0.815)],
          [1, -0.044, -0.073, -0.082, noseWidth * 0.303],
        ];
  const row = (u: number, y: number, d: number, w: number): Row => [
    x0 + length * u,
    y0 + y * H,
    d * H,
    w * width,
  ];
  jaws(
    face.map(([u, top, seam, , w]) => row(u, (top + seam) / 2, (top - seam) / 2, w)),
    face.map(([u, , seam, b, w]) =>
      row(u * 0.985, (seam + b) * 0.5 - 0.008, (seam - b) * 0.5, w * 0.933),
    ),
    turtle ? 0.49 : plesio ? 0.332 : 0.27,
  );
  loft(
    face.map(([u, , seam, , w]) => row(u * 0.991, seam - 0.005, 0.019, w * 0.765)),
    0x311f19,
    'jaw',
    14,
    3,
  );
  const feature = (u: number, k: number) => {
    const i = face.findIndex((r) => r[0] >= u),
      a = face[i - 1],
      b = face[i];
    return a[k] + ((b[k] - a[k]) * (u - a[0])) / (b[0] - a[0]);
  };
  for (const side of sides) {
    const eye = 'eye' + side,
      r = H * (turtle ? 0.029 : plesio ? 0.031 : broad ? 0.029 : 0.032),
      z = side * width * (turtle ? 0.92 : plesio ? 0.963 : 0.89);
    oval(
      eyeX,
      eyeY + r * 0.99,
      z * 0.88,
      r * 1.91,
      r * 0.78,
      r * (plesio || turtle ? 0.814 : 1.27),
      'brow',
      'head',
      -9,
    );
    oval(eyeX, eyeY, z, r * 1.49, r * 0.915, r * 0.77, 0x1b1911, eye);
    // A shallow orbital ridge blends the eyelid into the cranial table.
    const ridge: Row[] = [];
    for (let j = 0; j <= 12; j++) {
      const u = j / 12,
        a = sin(PI * u);
      ridge.push([
        eyeX + r * (u - 0.53) * 5.27,
        eyeY + r * (0.79 + 0.47 * a - 0.29 * u),
        r * (0.15 + 0.48 * a),
        r * (0.41 + 0.58 * a),
        z * (0.68 + 0.24 * a),
      ]);
    }
    loft(ridge, 'brow', 'head', 10, 2);
    cornea(
      eyeX,
      eyeY,
      z + side * r * 1.039,
      r * 0.937,
      plesio ? 0x817243 : turtle ? 0xa36127 : 0xc1963e,
      eye,
      turtle ? 0.36 : 0.193,
      !plesio && !turtle,
    );
    for (const sign of sides) {
      const rim: Row[] = [];
      for (let i = 0; i <= 10; i++) {
        const t = i / 10,
          q = sin(t * PI);
        rim.push([
          eyeX + (t - 0.5) * r * 3.27,
          eyeY + r * (sign * (0.182 + 0.536 * q) - 0.182 * t),
          0.282 * r,
          0.349 * r,
          z + r * side * (0.849 * q - 0.095),
        ]);
      }
      loft(rim, 'limb', [eye, 'head', 0.41], 9, 2);
    }
    const nostril = turtle ? 0.874 : long ? 0.38 : plesio ? 0.546 : 0.923;
    const nx = x0 + length * nostril,
      ny = y0 + feature(nostril, 1) * H,
      nz = side * feature(nostril, 4) * width * 0.44;
    const nr = H * (turtle ? 0.021 : long ? 0.031 : plesio ? 0.017 : 0.039);
    // The nostril sits flush in an elongated low rim on the cranial roof.
    const level = ny - (long ? 0.005 : 0.019) * H;
    oval(nx, level, nz, nr * 1.59, nr * 0.581, nr * 0.928, 'brow', 'head', turtle ? -21 : 0);
    oval(
      nx + 0.071 * nr,
      level + 0.428 * nr,
      nz,
      nr * 0.933,
      nr * 0.206,
      nr * 0.53,
      0x13140e,
      'head',
      turtle ? -21 : 0,
    );
    if (!turtle && !plesio) {
      const rows: Row[] = [];
      for (let j = 0; j <= 16; j++) {
        const t = j / 16,
          u = 0.122 + 0.72 * t;
        const ridge = sin(t * PI) ** 0.45;
        const w = feature(u, 4);
        rows.push([
          x0 + length * u,
          y0 + H * (feature(u, 1) - 0.034),
          H * (0.007 + 0.045 * ridge),
          width * w * (0.111 + 0.124 * ridge),
          side * w * width * (0.617 - 0.34 * t),
        ]);
      }
      loft(rows, 'brow', 'head', 14, 3);
    }
    if (!turtle)
      for (let i = 0; i < 15; i++) {
        const u = 0.365 + i * 0.042,
          dir = i % 3 === 0 ? 1 : -1;
        const x = x0 + length * u,
          y = y0 + (feature(u, 2) - 0.005) * H,
          z = side * width * feature(u, 4) * (broad ? 0.754 : 0.716);
        const size =
          H * (0.022 + 0.016 * cos(i * 2.8) ** 2 + (i === 12 ? 0.023 : 0)) * (plesio ? 0.648 : 1);
        loft(
          [
            [x, y - dir * size * 0.72, 0.012 * H, 0.012 * H, z, dir * 90],
            [x, y, 0.009 * H, 0.009 * H, z, dir * 90],
            [x - 0.006 * H, y + dir * size, 0.001, 0.001, z, dir * 94],
          ],
          0xdbc69d,
          dir === 1 ? 'jaw' : 'head',
          7,
          2,
        );
      }
    // Sweep transverse sections outwards from the girdles. The leading edge
    // is convex, and each blade tapers to a thin backswept tip.
    for (const front of [false, true]) {
      const x = front ? shoulder * L : 0,
        k = (front ? 'front' : 'back') + side;
      const limb: Row[] = plesio
        ? [
            [0.126, 0.522, 0.092, 0.132, 0],
            [0.366, 0.434, 0.102, 0.163, 0],
            [0.567, 0.345, 0.073, 0.159, -0.109],
            [0.822, 0.292, 0.058, 0.226, -0.185],
            [1.058, 0.263, 0.041, 0.196, -0.326],
            [1.27, 0.222, 0.027, 0.079, -0.54],
            [1.363, 0.209, 0.003, 0.006, -0.652],
          ]
        : [
            [0.149, 0.469, 0.145, 0.159, 0],
            [0.354, 0.437, 0.139, 0.178, -0.043],
            [0.51, 0.316, 0.115, 0.134, -0.139],
            [0.556, 0.249, 0.089, 0.109, -0.146],
            [0.579, 0.151, 0.071, 0.089, -0.052],
            [0.602, 0.079, 0.062, 0.105, 0.03],
            [0.634, 0.051, 0.044, 0.138, 0.085],
            [0.704, 0.046, 0.017, 0.104, 0.123],
          ];
      const size = plesio && !front ? 0.864 : turtle ? 1.172 : broad ? 1.129 : 1;
      loft(
        limb.map(([d, y, h, w, dx = 0]) => [
          d * H * size,
          y * H,
          h * H,
          w * H,
          -side * (x + dx * H),
        ]),
        'limb',
        (_, t) => [front ? 'chest' : 'hips', k, MathUtils.smoothstep(t, 0, 1.52)],
        24,
        5,
        side,
      );
      if (!plesio) {
        // The shank turns down from the elbow. Rotate the section there so
        // it retains volume even when seen along the axis of the humerus.
        loft(
          [
            [x - 0.14 * H, 0.333 * H, 0.096 * H, 0.096 * H, side * 0.51 * size * H, -86],
            [x - 0.112 * H, 0.23 * H, 0.107 * H, 0.094 * H, side * 0.549 * size * H, -68],
            [x + 0.016 * H, 0.09 * H, 0.082 * H, 0.067 * H, side * 0.591 * size * H, -52],
            [x + 0.094 * H, 0.051 * H, 0.046 * H, 0.105 * H, side * 0.623 * size * H, -12],
          ],
          'limb',
          k,
          12,
          4,
        );
        oval(
          x + 0.123 * H,
          0.054 * H,
          side * 0.641 * size * H,
          0.126 * H,
          0.05 * H,
          0.149 * H,
          'limb',
          k,
        );
      }
      if (!plesio)
        for (let j = -1; j <= 2; j++) {
          const z = side * H * size * (0.63 + 0.064 * j),
            dx = x + H * (0.293 - 0.024 * j * j);
          loft(
            [
              [x + 0.073 * H, 0.057 * H, 0.041 * H, 0.045 * H, z, 0],
              [dx, 0.029 * H, 0.027 * H, 0.028 * H, z + side * 0.035 * H, 0],
              [dx + 0.064 * H, 0.013 * H, 0.004, 0.004, z + side * 0.051 * H, 0],
            ],
            'limb',
            k,
            8,
            3,
          );
        }
    }
  }
  if (turtle) {
    // Pale plastron and a compact terminal club beneath the paired spikes.
    oval(0.139 * L, 0.324 * H, 0, 0.246 * L, 0.097 * H, 0.737 * H, 'mandible', 'hips');
    oval(-0.377 * L, 0.322 * H, 0, 0.048 * L, 0.127 * H, 0.151 * H, 'crest', 'tail6');
    const shell: Row[] = [],
      lip: Row[] = [];
    for (let i = -20; i <= 20; i++) {
      const u = i / 20,
        r = Math.sqrt(Math.max(0, 1 - u * u));
      shell.push([(0.139 + u * 0.266) * L, H * (0.428 + 0.112 * r), H * 0.305 * r, H * 0.805 * r]);
      lip.push([(0.139 + u * 0.27) * L, H * (0.41 + 0.042 * r), H * 0.048 * r, H * 0.85 * r]);
    }
    loft(shell, 'shell', 'hips', 76, 3);
    loft(lip, 'crest', 'hips', 40, 4);
    for (const side of sides)
      for (let i = 0; i < 12; i++) {
        const a = ((i + 0.5) * PI) / 12,
          x = (0.139 + 0.258 * cos(a)) * L,
          z = side * H * 0.82 * sin(a);
        loft(
          [
            [x, 0.42 * H, 0.034 * H, 0.103 * H, z * 0.9, 94],
            [x - 0.031 * H, 0.477 * H, 0.063 * H, 0.076 * H, z, 97],
            [x - 0.092 * H, 0.502 * H, 0.009 * H, 0.006 * H, z * 1.063, 129],
          ],
          'brow',
          'hips',
          8,
          3,
        );
      }
    for (const side of sides)
      for (const x of [-0.396, -0.364, -0.33, 0.357, 0.385, 0.412]) {
        const y = x < 0 ? 0.36 : 0.581;
        loft(
          [
            [x * L, y * H, 0.036 * H, 0.037 * H, side * 0.069 * H, 90],
            [x * L - 0.046 * H, (y + 0.106) * H, 0.002, 0.002, side * 0.163 * H, 111],
          ],
          'crest',
          bind(x * L),
          8,
          3,
        );
      }
  } else if (!plesio) {
    // Paired osteoderm ridges converge into a single keel at the tail tip.
    for (let i = 0; i < 30; i++) {
      const x = L * (-0.43 + i * (long ? 0.0221 : 0.024)),
        k = spine.findIndex((r) => r[0] >= x),
        a = spine[k - 1],
        b = spine[k];
      const [y, h, w] = [1, 2, 3].map(
        (n) => a[n]! + ((b[n]! - a[n]!) * (x - a[0])) / (b[0] - a[0]),
      );
      for (const v of x < -0.29 * L
        ? [0]
        : x < -0.09 * L
          ? [-0.31, 0.31]
          : [-0.61, -0.2, 0.2, 0.61]) {
        const top = y + h * Math.sqrt(1 - v * v),
          d = H * (x < -0.09 * L ? 0.071 : broad ? 0.061 : long ? 0.044 : 0.032),
          r = w * (v === 0 ? 0.73 : 0.237);
        loft(
          [
            [-0.012, 0.04, 0.1, 0.58],
            [-0.007, 0.255, 0.829, 0.94],
            [-0.004, 0.422, 1, 1],
            [0.007, 0.111, 0.619, 0.982],
            [0.012, 0, 0.209, 0.66],
          ].map(([u, e, f, g]) => [x + u * L, top + e * d, f * d, r * g, v * w]),
          'crest',
          bind,
          9,
          2,
        );
      }
    }
  }
  return build();
}

export function paddle(s: FaunaSpeciesConfig, rig: Rig, m: Motion, swim: number, turn = 0) {
  m.contacts.length = 0;
  const b = rig.nodes,
    plesio = s.id === 'leptocleidus',
    turtle = s.id === 'proganochelys';
  const { walk, run, sleep, feed } = m.weights,
    speed = walk + run;
  const phase = m.maneuver?.phase ?? m.time * (turtle ? 2.4 : 3.18),
    step = m.stride * 2 * PI;
  const landPower = (0.19 + 0.81 * speed) * (1 - sleep);
  const power = m.maneuver ? m.maneuver.effort * (1 - sleep) : landPower;
  const stroke = landPower + swim * (power - landPower);
  b.hips.rotation.x = swim * stroke * (turtle ? 0.041 : 0.076) * sin(phase - 0.66);
  b.chest.rotation.set(0, 0.041 * stroke * sin(phase), 0.01 * sin(phase * 0.6));
  b.neck.rotation.set(0, 0.074 * sin(phase * 0.56), 0.034 * cos(phase) - 0.17 * feed);
  b.head.rotation.set(0.028 * sin(phase * 0.83), 0.053 * cos(phase * 0.59), -0.028 * cos(phase));
  if (!plesio) {
    // Stabilize the snout as the body sculls. A turtle steers primarily
    // with its paddles, without twisting the shell around its neck.
    if (turtle) b.chest.rotation.y = 0;
    b.neck.rotation.y -= swim * b.chest.rotation.y * 0.84;
    b.head.rotation.x -= b.hips.rotation.x * 0.56;
  }
  if (plesio) {
    const sweep = 0.163 * stroke * sin(phase * 0.61);
    b.neck.rotation.y += sweep;
    b.midNeck.rotation.set(0, -1.67 * sweep, 0.067 * stroke * cos(phase - 0.97));
    b.head.rotation.y += 0.64 * sweep;
    b.head.rotation.z -= 0.052 * stroke * cos(phase - 0.97);
  }
  b.jaw.rotation.z = -0.015 - 0.19 * feed * (0.64 + 0.36 * cos(phase * 2));
  for (let j = 1; j <= 6; j++)
    b['tail' + j].rotation.set(
      0,
      (plesio || turtle ? 0.036 : 0.153) *
        ((1 - swim) * landPower * sin(step - j * 0.51) +
          swim * power * (turtle || plesio ? 1 : 0.44 + 0.15 * j) * sin(phase - j * 0.59)),
      0,
    );
  for (const side of sides) {
    b['eye' + side].scale.y = Math.max(
      0.015,
      (1 - sleep) * Math.min(1, abs((m.time % 5) - 2.5) * 11),
    );
    for (const front of [false, true]) {
      const k = (front ? 'front' : 'back') + side;
      const beat = phase - (front ? 0 : 1.55) + (turtle && side < 0 ? PI : 0);
      if (plesio)
        b[k].rotation.set(
          -side * (0.21 + 0.566 * stroke * sin(beat)),
          side * 0.214 * stroke * cos(beat),
          0.37 * stroke * cos(beat + 0.26),
        );
      else {
        const land = (1 - swim) * speed,
          cycle = step + (side === 1 ? PI : 0) + (front ? PI : 0);
        const outside = side * turn;
        const tuck = turtle
          ? 0.37 + 0.65 * sin(beat) * power * (1 + 0.42 * outside)
          : 1.04 + 0.31 * power + 0.105 * outside + 0.084 * power * cos(beat);
        const arc = 1 + side * 0.3 * (m.maneuver?.sweep ?? 0);
        b[k].rotation.set(
          -side * (0.21 * land * Math.max(0, sin(cycle)) + swim *
            (0.39 + (turtle ? 0.22 * power * cos(beat) : 0))),
          side * (0.46 * land * cos(cycle) * arc - swim * tuck),
          0,
        );
      }
    }
  }
}
