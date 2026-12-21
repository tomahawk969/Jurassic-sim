import { BufferGeometry, Color, Float32BufferAttribute, Uint16BufferAttribute } from 'three';
import { skeleton, sides } from './motion';

const { sin, cos, PI, abs, exp } = Math;
const smooth = (x: number) => {
  const a = Math.min(1, Math.max(0, x));
  return a * a * (3 - 2 * a);
};
const band = (x: number) => exp(-x * x);
const dark = 0x191c16,
  horn = 0x342f24,
  bone = 0xe6d6af,
  lip = 0x574c34;
type Tint = number | 'hide' | 'limb' | 'belly' | 'brow';
type Row = [x: number, y: number, depth: number, width: number, z?: number, tilt?: number];
type Weights = string | [string, string, number];
type Binding = string | ((x: number, t: number) => Weights);

function bodyWeights(x: number): Weights {
  if (x > 1.47) return ['neck', 'head', smooth((x - 1.47) / 0.34)];
  if (x > 0.83) return ['chest', 'neck', smooth((x - 0.83) / 0.52)];
  if (x > 0) return ['hips', 'chest', smooth(x / 0.8)];
  const t = Math.max(0, Math.min(6, (-x - 0.16) / 0.72));
  const index = Math.floor(t);
  if (index === 6) return 'tail6';
  return [index === 0 ? 'hips' : 'tail' + index, 'tail' + (index + 1), smooth(t - index)];
}

function paint(tint: Tint, x: number, y: number, z: number, up: number) {
  if (typeof tint === 'number') return new Color(tint);
  const side = abs(z);
  const m =
    0.5 +
    0.23 * sin(7 * x + sin(11 * y + 4 * side)) +
    0.15 * sin(19 * x - 14 * y + sin(18 * side)) +
    0.1 * cos(38 * y + x * 23);
  if (tint === 'brow') return new Color(0x683219).lerp(new Color(0xb46e34), m * 0.6 + 0.35 * up);
  const skin = new Color(0x293e33).lerp(new Color(0x829660), m);
  if (tint === 'limb') {
    skin.multiplyScalar(0.42 + 0.55 * smooth(y / 1.4) + 0.18 * cos(y * 9 + side * 4 + x * 3));
    return skin.lerp(new Color(horn), 0.62 * smooth((0.44 - y) / 0.39));
  }
  if (tint === 'hide') {
    const mottling =
      sin(26 * x + 6 * cos(13 * y) + 21 * side) * sin(20 * y + 14 * side + cos(x * 12));
    skin.multiplyScalar(1 + 0.21 * mottling);
  }
  const belly = new Color(0xb6a379).lerp(new Color(0xe1ce9d), m);
  if (tint === 'belly') return belly.multiplyScalar(0.58 + 0.27 * m);
  const phase = x * 13.8 + sin(5 * x + 1.7 * y) + 2.1 * side + sin(11 * y + 12 * x) * 0.42;
  const stripe = smooth((cos(phase) + 0.25 * cos(phase * 2.4 + 6 * y) - 0.15) * 1.85);
  const dorsal = smooth((up + 0.17 + 0.27 * sin(2.5 * x)) / 0.84);
  skin.lerp(new Color(0x172821), dorsal * (0.37 + 0.56 * stripe) * smooth((1.93 - x) / 0.52));
  skin.lerp(belly, smooth((-up - 0.32 + 0.13 * sin(x * 11 + y * 3)) / 0.55) * 0.84);
  if (x > 1.71) {
    const socket = band((x - 2.02) / 0.18) * band((y - 2.675) / 0.115);
    skin.lerp(
      new Color(0x1a2118),
      Math.min(1, 1.35 * socket + 0.5 * band((y - 2.654 - 0.04 * sin(x * 12)) / 0.05)),
    );
  }
  return skin;
}

// Each ring is perpendicular to a local axis in the sagittal plane.
// Interpolated radii give the neck, knees and toes a continuous profile.
export function sculpt() {
  const rig = skeleton();
  const names = rig.rig.bones.map((b) => b.name);
  const positions: number[] = [],
    indices: number[] = [],
    colors: number[] = [],
    uv: number[] = [],
    skin: number[] = [],
    weights: number[] = [];
  function vertex(
    x: number,
    y: number,
    z: number,
    u: number,
    v: number,
    col: Color,
    bind: Weights,
  ) {
    const [a, b, w] = typeof bind === 'string' ? [bind, bind, 0] : bind;
    positions.push(x, y, z);
    colors.push(col.r, col.g, col.b);
    uv.push(u, v);
    skin.push(names.indexOf(a), names.indexOf(b), 0, 0);
    weights.push(1 - w, w, 0, 0);
  }
  function loft(rows: Row[], tint: Tint, bind: Binding, n = 12, steps = 3) {
    const first = positions.length / 3;
    const count = steps * (rows.length - 1);
    for (let i = 0; i <= count; i++) {
      const k = Math.min(rows.length - 2, Math.floor(i / steps)),
        t = i / steps - k;
      const value = (key: number) => {
        const a = rows[Math.max(0, k - 1)][key] ?? 0,
          b = rows[k][key] ?? 0,
          c = rows[k + 1][key] ?? 0,
          d = rows[Math.min(k + 2, rows.length - 1)][key] ?? 0;
        return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
      };
      const x = value(0),
        y = value(1),
        d = Math.max(0.0005, value(2)),
        w = Math.max(0.0005, value(3)),
        z = value(4),
        angle = (value(5) * PI) / 180;
      const joint = typeof bind === 'string' ? bind : bind(x, i / steps);
      for (let j = 0; j < n; j++) {
        const a = (2 * j * PI) / n,
          up = cos(a),
          side = sin(a);
        const fold =
          tint === 'hide'
            ? 0.012 * sin(44 * x + 6 * up + sin(11 * x)) * band((x - 1.29) / 0.36) +
              0.005 * sin(31 * x + sin(a * 4)) * band((x - 0.56) / 0.47)
            : 0;
        const px = x - d * up * sin(angle),
          py = y + d * up * cos(angle),
          pz = z + side * (w + fold);
        const col = paint(tint, px, py, pz, up);
        const textured = typeof tint !== 'number';
        const scale = tint === 'limb' ? 1.94 : 1.67;
        vertex(
          px,
          py,
          pz,
          textured ? (px + 0.49 * pz) * scale : 0,
          textured ? (py + 0.38 * pz) * scale : 0,
          col,
          joint,
        );
        if (i > 0) {
          const q = first + i * n + j,
            r = first + i * n + ((j + 1) % n);
          indices.push(q - n, r - n, q, r - n, r, q);
        }
      }
    }
    const end = first + count * n;
    for (let i = 1; i < n - 1; i++)
      indices.push(first, first + i + 1, first + i, end, end + i, end + i + 1);
  }
  function oval(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: Tint,
    bind: string,
    angle = 0,
    n = 12,
  ) {
    const r = (angle * PI) / 180;
    const rings: Row[] = [];
    for (let i = 0; i <= 8; i++) {
      const a = (PI * i) / 8;
      rings.push([
        x - w * cos(a) * cos(r),
        y - w * cos(a) * sin(r),
        h * sin(a),
        d * sin(a),
        z,
        angle,
      ]);
    }
    loft(rings, color, bind, n, 1);
  }
  loft(
    [
      [-4.87, 1.64, 0.003, 0.003],
      [-4.61, 1.61, 0.035, 0.029],
      [-3.85, 1.62, 0.082, 0.069],
      [-3.1, 1.73, 0.137, 0.107],
      [-2.22, 1.91, 0.2, 0.168],
      [-1.54, 2.03, 0.292, 0.248],
      [-0.97, 2.11, 0.4, 0.355],
      [-0.48, 2.1, 0.54, 0.456],
      [0, 2.037, 0.661, 0.503],
      [0.41, 1.96, 0.662, 0.525],
      [0.82, 1.91, 0.604, 0.466],
      [1.049, 1.999, 0.522, 0.372, 0, 8],
      [1.242, 2.144, 0.44, 0.323, 0, 25],
      [1.37, 2.302, 0.333, 0.257, 0, 43],
      [1.545, 2.506, 0.276, 0.23, 0, 36],
      [1.72, 2.61, 0.249, 0.225, 0, 12],
      [1.87, 2.625, 0.195, 0.212],
      [2.025, 2.6, 0.1, 0.121],
    ],
    'hide',
    bodyWeights,
    32,
    7,
  );
  // Skull, cheek arch, deep lower jaw and mouth lining.
  loft(
    [
      [1.61, 2.595, 0.12, 0.14],
      [1.745, 2.617, 0.26, 0.235],
      [1.931, 2.622, 0.284, 0.254],
      [2.102, 2.616, 0.254, 0.235],
      [2.27, 2.603, 0.222, 0.196],
      [2.5, 2.567, 0.173, 0.154],
      [2.69, 2.554, 0.15, 0.126],
      [2.757, 2.536, 0.108, 0.099],
      [2.782, 2.535, 0.059, 0.047],
    ],
    'hide',
    'head',
    28,
    5,
  );
  loft(
    [
      [1.75, 2.434, 0.095, 0.15],
      [1.91, 2.391, 0.138, 0.222],
      [2.16, 2.36, 0.089, 0.187],
      [2.37, 2.355, 0.075, 0.143],
      [2.61, 2.35, 0.071, 0.119],
      [2.706, 2.369, 0.048, 0.083],
      [2.74, 2.38, 0.016, 0.04],
    ],
    'belly',
    'jaw',
    20,
    4,
  );
  oval(2.29, 2.43, 0, 0.46, 0.038, 0.165, 0x341d1a, 'head');
  oval(2.265, 2.415, 0, 0.43, 0.036, 0.146, 0x753c31, 'jaw');
  for (const s of sides) {
    const a = 'arm' + s,
      f = 'forearm' + s,
      h = 'hand' + s;
    const thigh = 'thigh' + s,
      shin = 'shin' + s,
      ankle = 'ankle' + s,
      foot = 'foot' + s;
    const z = s * 0.35;
    // Paired lacrimal crests, orbital ridge and a tapered charcoal eye stripe.
    oval(1.927, 2.524, s * 0.216, 0.182, 0.121, 0.055, 'hide', 'head', -11, 16);
    loft(
      [
        [1.81, 2.759, 0.016, 0.024, s * 0.176],
        [1.949, 2.785, 0.039, 0.046, s * 0.218],
        [2.081, 2.811, 0.066, 0.048, s * 0.213],
        [2.174, 2.807, 0.046, 0.038, s * 0.188],
        [2.301, 2.732, 0.012, 0.016, s * 0.15],
      ],
      'brow',
      'head',
      14,
      4,
    );
    loft(
      [
        [1.973, 2.81, 0.043, 0.023, s * 0.195],
        [2.023, 2.849, 0.075, 0.038, s * 0.2],
        [2.07, 2.875, 0.05, 0.029, s * 0.204],
        [2.145, 2.83, 0.022, 0.018, s * 0.205],
      ],
      'brow',
      'head',
      12,
      3,
    );
    oval(2.024, 2.68, s * 0.247, 0.091, 0.059, 0.023, 0x202119, 'head', -6, 18);
    oval(2.025, 2.68, s * 0.254, 0.068, 0.042, 0.037, 0x130f0a, 'eye' + s, 0, 18);
    oval(2.034, 2.68, s * 0.281, 0.042, 0.038, 0.019, 0xf5aa24, 'iris' + s, 0, 20);
    oval(2.04, 2.68, s * 0.298, 0.017, 0.031, 0.006, 0x080907, 'iris' + s);
    oval(2.052, 2.695, s * 0.304, 0.008, 0.008, 0.004, 0xfff7dc, 'iris' + s);
    oval(2.612, 2.606, s * 0.129, 0.054, 0.033, 0.016, lip, 'head', 13);
    oval(2.616, 2.608, s * 0.14, 0.035, 0.019, 0.01, dark, 'head', 13);
    loft(
      [
        [1.93, 2.458, 0.008, 0.015, s * 0.195],
        [2.16, 2.43, 0.012, 0.013, s * 0.153],
        [2.39, 2.423, 0.009, 0.015, s * 0.135],
        [2.62, 2.418, 0.01, 0.013, s * 0.094],
        [2.746, 2.443, 0.007, 0.007, s * 0.064],
      ],
      dark,
      'head',
      8,
      4,
    );
    for (let i = 0; i < 12; i++) {
      const x = 2.09 + i * 0.052,
        p = i / 11;
      const base = 2.45 - 0.023 * p;
      const side = s * (0.128 - 0.056 * p);
      const size = 0.044 + 0.039 * sin(PI * p);
      loft(
        [
          [x, base, 0.02, 0.013, side, -90],
          [x + 0.002, base - 0.029, 0.018, 0.012, side, -90],
          [x - 0.016, base - size, 0.001, 0.001, side, -105],
        ],
        bone,
        'head',
        7,
        2,
      );
    }
    // Shoulder, elbow, carpus and three inward-facing, hooked fingers.
    loft(
      [
        [1.01, 2.105, 0.061, 0.038, s * 0.369, -85],
        [1.062, 1.926, 0.156, 0.129, s * 0.373, -86],
        [1, 1.71, 0.123, 0.099, s * 0.405, -100],
        [0.899, 1.464, 0.082, 0.071, s * 0.425, -93],
        [1.029, 1.354, 0.075, 0.061, s * 0.423, -42],
        [1.24, 1.22, 0.049, 0.041, s * 0.412, -42],
        [1.29, 1.124, 0.08, 0.041, s * 0.397, -65],
        [1.307, 1.061, 0.064, 0.032, s * 0.383, -77],
      ],
      'limb',
      (_, t) => (t < 3.8 ? [a, f, smooth((t - 2.42) / 1.14)] : [f, h, smooth(t - 4.48)]),
      14,
      4,
    );
    for (let i = -1; i <= 1; i++) {
      const x = 1.303 + i * 0.049,
        y = 1.055 + 0.021 * abs(i);
      loft(
        [
          [x, y + 0.047, 0.024, 0.023, 0.385 * s, -86],
          [x + 0.008, y - 0.043, 0.024, 0.021, 0.353 * s, -79],
          [x + 0.03, y - 0.069, 0.015, 0.015, 0.322 * s, -48],
        ],
        'limb',
        h,
        9,
        3,
      );
      loft(
        [
          [x + 0.013, y - 0.045, 0.022, 0.02, 0.344 * s, -67],
          [x + 0.035, y - 0.085, 0.016, 0.016, 0.31 * s, -36],
          [x + 0.051, y - 0.087, 0.011, 0.009, 0.272 * s, -2],
          [x + 0.061, y - 0.061, 0.001, 0.001, 0.25 * s, 28],
        ],
        dark,
        h,
        9,
        3,
      );
    }
    // Blend across both sides of each hinge instead of intersecting rigid cylinders.
    loft(
      [
        [-0.092, 2.474, 0.089, 0.057, z, -80],
        [-0.05, 2.298, 0.352, 0.195, z, -79],
        [0.037, 2.062, 0.425, 0.268, z, -77],
        [0.161, 1.786, 0.376, 0.256, z, -69],
        [0.353, 1.504, 0.282, 0.2, z, -56],
        [0.48, 1.26, 0.193, 0.155, z, -91],
        [0.34, 1.078, 0.214, 0.156, z, -129],
        [0.097, 0.89, 0.19, 0.134, z, -132],
        [-0.116, 0.687, 0.114, 0.093, z, -134],
        [-0.28, 0.53, 0.095, 0.082, z, -96],
        [-0.218, 0.367, 0.086, 0.074, z, -69],
        [-0.1, 0.105, 0.092, 0.097, z, -75],
        [-0.08, 0.057, 0.084, 0.094, z, -78],
      ],
      'limb',
      (_, t) =>
        t < 2
          ? ['hips', thigh, smooth(t / 2)]
          : t < 7
            ? [thigh, shin, smooth((t - 4.26) / 1.5)]
            : t < 10
              ? [shin, ankle, smooth((t - 8.36) / 1.2)]
              : [ankle, foot, smooth((t - 10.4) / 1.25)],
      22,
      4,
    );
    oval(-0.057, 0.083, z, 0.148, 0.079, 0.115, 'limb', foot);
    for (let i = -1; i <= 1; i++) {
      const end = i === 0 ? 0.32 : 0.232,
        dz = i * 0.141;
      loft(
        [
          [-0.11, 0.09, 0.074, 0.069, z + i * 0.035],
          [0.018, 0.072, 0.07, 0.064, z + dz * 0.39],
          [end * 0.58, 0.058, 0.054, 0.054, z + dz * 0.78],
          [end * 0.84, 0.053, 0.05, 0.049, z + dz * 0.93],
          [end, 0.056, 0.036, 0.034, z + dz],
        ],
        'limb',
        foot,
        12,
        3,
      );
      loft(
        [
          [end - 0.04, 0.064, 0.041, 0.037, z + dz],
          [end + 0.027, 0.073, 0.038, 0.029, z + dz * 1.03],
          [end + 0.087, 0.046, 0.018, 0.016, z + dz * 1.085],
          [end + 0.127, 0.012, 0.001, 0.001, z + dz * 1.117],
        ],
        horn,
        foot,
        10,
        3,
      );
    }
    loft(
      [
        [-0.149, 0.237, 0.037, 0.032, z],
        [-0.232, 0.162, 0.032, 0.028, z],
        [-0.287, 0.128, 0.002, 0.001, z],
      ],
      horn,
      foot,
      10,
      2,
    );
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(skin, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return { geometry, ...rig };
}
