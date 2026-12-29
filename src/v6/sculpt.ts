import { BufferGeometry, Color, Float32BufferAttribute, Uint16BufferAttribute } from 'three';
import { skull, cheek, mouth } from './head';
import { skeleton, sides } from './motion';

const { sin, cos, PI, abs, exp } = Math;
const smooth = (x: number) => {
  const a = Math.min(1, Math.max(0, x));
  return a * a * (3 - 2 * a);
};
const band = (x: number) => exp(-x * x);
const dark = 0x191c16,
  horn = 0x342f24;
export type Tint =
  | number
  | 'shell'
  | 'wing'
  | 'hide'
  | 'limb'
  | 'brow'
  | 'crest'
  | 'skull'
  | 'mandible'
  | 'muzzle'
  | 'chin'
  | 'lid';
export type Row = [x: number, y: number, depth: number, width: number, z?: number, tilt?: number];
export type Weights = string | [string, string, number];
type Binding = Weights | ((x: number, t: number) => Weights);

export type Loft = (rows: Row[], tint: Tint, bind: Binding, n?: number, steps?: number) => void;
export type Oval = (
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  color: Tint,
  bind: string,
  angle?: number,
  n?: number,
) => void;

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
  if (tint === 'lid') return new Color(0x4a3926).lerp(new Color(0xa28a50), m * 0.62);
  if (tint === 'brow' || tint === 'crest') {
    const wear = Math.max(0, sin(128 * x + 11 * y + sin(64 * z) * 0.7));
    const ridge = new Color(0x384331).lerp(new Color(0x8b4224), smooth((y - 2.773) / 0.115));
    return ridge
      .lerp(new Color(0xc19259), 0.43 * smooth((y - 2.84) / 0.14))
      .multiplyScalar(0.65 + m * 0.6 + 0.14 * wear);
  }
  const skin = new Color(0x192e29).lerp(new Color(0x8a965f), m);
  if (tint === 'limb') {
    const fleck = sin(17 * x + sin(25 * y) + 7 * side) + sin(32 * y + 18 * side);
    skin.lerp(new Color(0x243225), 0.54 * smooth((fleck - 0.13) * 0.78) * smooth(y - 0.58));
    skin.multiplyScalar(0.44 + 0.55 * smooth(y / 1.5) + 0.17 * cos(y * 10 + side * 4 + x * 3));
    skin.lerp(new Color(0xb3a676), 0.45 * smooth((0.33 - side) / 0.22));

    return skin.lerp(new Color(horn), 0.62 * smooth((0.44 - y) / 0.39));
  }
  if (tint === 'hide') {
    const mottling =
      sin(26 * x + 6 * cos(13 * y) + 21 * side) * sin(20 * y + 14 * side + cos(x * 12));
    skin.multiplyScalar(1 + 0.21 * mottling);
  }
  const belly = new Color(0x86704c).lerp(new Color(0xdbc393), m);

  if (tint === 'mandible' || tint === 'chin') {
    return skin
      .lerp(belly, 0.35 + 0.45 * smooth((2.41 - y) / 0.16))
      .multiplyScalar(0.61 + 0.35 * m);
  }
  if (tint === 'skull' || tint === 'muzzle') {
    const arc = mouth(x);
    const shadow = band((y - 2.672 - 0.025 * cos((x - 2) * 9)) / 0.075);
    skin.lerp(new Color(0x20211b), shadow * smooth((2.47 - x) / 0.33) * 0.91);
    skin.lerp(new Color(0x746137), 0.7 * smooth((x - 2.17) / 0.6));
    skin.lerp(new Color(0xb19060), 0.62 * smooth((arc + 0.11 - y) / 0.11));
    const fleck = sin(62 * x + 22 * y) * sin(51 * y + 22 * z + sin(33 * x));
    return skin.multiplyScalar(0.9 + 0.26 * fleck + 0.13 * m + 0.12 * up);
  }

  const phase =
    x * 14.8 +
    1.8 * sin(4.7 * x + 1.16 * y) +
    3.7 * side +
    sin(11 * y + 12 * x) * 0.58 +
    sin(22 * x - 23 * y) * 0.23;
  const stripe = smooth((cos(phase) + 0.25 * cos(phase * 2.4 + 6 * y) - 0.15) * 1.85);
  const dorsal = smooth((up + 0.17 + 0.27 * sin(2.5 * x)) / 0.84);
  skin.lerp(new Color(0x0e201e), dorsal * (0.24 + 0.74 * stripe) * smooth((1.93 - x) / 0.52));
  const lateralStripe = band((up - 0.1 - 0.059 * sin(3 * x) - 0.055 * cos(12 * x)) / 0.122);
  skin.lerp(new Color(0xb1a15e), 0.54 * lateralStripe * (1 - stripe * 0.74));
  skin.lerp(belly, smooth((-up - 0.32 + 0.13 * sin(x * 11 + y * 3)) / 0.55) * 0.84);
  const freckles = sin(23 * x + 6 * sin(7 * y)) * sin(26 * y + 6 * x + 11 * side);
  skin.lerp(new Color(0x112721), 0.54 * smooth((freckles - 0.29) * 2) * band((up - 0.24) / 0.48));
  const shoulder = band((x - 1.03) / 0.18) * band((y - 1.83) / 0.31);
  const hip = band((x - 0.12) / 0.49) * band((y - 1.77) / 0.56);
  skin.multiplyScalar(1 - 0.28 * shoulder - 0.35 * hip);
  return skin;
}

// Each ring is perpendicular to a local axis in the sagittal plane.
// Interpolated radii give the neck, knees and toes a continuous profile.
export function sculpt() {
  const rig = skeleton();
  const { loft, oval, finish } = surface(rig);
  loft(
    [
      [-5.14, 1.77, 0.004, 0.004],
      [-4.86, 1.74, 0.036, 0.028],
      [-4.28, 1.74, 0.075, 0.068],
      [-3.48, 1.82, 0.128, 0.116],
      [-2.66, 1.94, 0.202, 0.174],
      [-1.92, 2.049, 0.286, 0.235],
      [-1.38, 2.106, 0.365, 0.306],
      [-0.92, 2.123, 0.475, 0.397],
      [-0.523, 2.09, 0.581, 0.474],
      [-0.22, 2.047, 0.641, 0.508],
      [0.075, 2.028, 0.682, 0.542],
      [0.425, 1.934, 0.754, 0.627],
      [0.741, 1.915, 0.722, 0.578],
      [0.996, 1.966, 0.595, 0.425, 0, 4],
      [1.182, 2.033, 0.494, 0.363, 0, 17],
      [1.315, 2.159, 0.431, 0.314, 0, 30],
      [1.437, 2.344, 0.391, 0.287, 0, 39],
      [1.546, 2.493, 0.315, 0.242, 0, 29],
      [1.681, 2.555, 0.282, 0.226, 0, 14],
      [1.797, 2.59, 0.236, 0.207],
      [1.919, 2.604, 0.135, 0.13],
    ],
    'hide',
    bodyWeights,
    40,
    7,
  );
  skull(loft, oval);
  for (const s of sides) {
    const a = 'arm' + s,
      f = 'forearm' + s,
      h = 'hand' + s;
    const thigh = 'thigh' + s,
      shin = 'shin' + s,
      ankle = 'ankle' + s,
      foot = 'foot' + s;
    const z = s * 0.35;
    // Shoulder, elbow, carpus and three inward-facing, hooked fingers.
    loft(
      [
        [0.952, 2.23, 0.068, 0.044, s * 0.314, -82],
        [1.075, 1.915, 0.159, 0.146, s * 0.4, -83],
        [1, 1.675, 0.136, 0.106, s * 0.418, -108],
        [0.876, 1.467, 0.091, 0.082, s * 0.425, -87],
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
      const x = 1.303 + i * 0.058,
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
          [x + 0.086, y - 0.105, 0.015, 0.012, 0.269 * s, -2],
          [x + 0.117, y - 0.072, 0.001, 0.001, 0.237 * s, 28],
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
        [-0.116, 2.504, 0.117, 0.039, z * 0.5, -87],
        [-0.081, 2.314, 0.389, 0.155, z * 0.81, -82],
        [-0.014, 2.052, 0.476, 0.299, z, -77],
        [0.158, 1.749, 0.437, 0.285, z, -66],
        [0.341, 1.502, 0.312, 0.235, z, -65],
        [0.458, 1.26, 0.191, 0.161, z, -90],
        [0.326, 1.078, 0.188, 0.144, z, -129],
        [0.099, 0.898, 0.161, 0.122, z, -132],
        [-0.128, 0.689, 0.106, 0.093, z, -126],
        [-0.264, 0.53, 0.102, 0.086, z, -96],
        [-0.218, 0.367, 0.086, 0.074, z, -69],
        [-0.1, 0.105, 0.092, 0.097, z, -75],
        [-0.08, 0.057, 0.084, 0.094, z, -78],
      ],
      'limb',
      (_, t) =>
        t < 3.5
          ? ['hips', thigh, smooth((t - 0.4) / 3.1)]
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
      const end = i === 0 ? 0.36 : 0.26,
        dz = i * 0.164;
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
  return finish();
}

interface SurfaceStyle {
  frequency: number;
  paint: typeof paint;
  cheek: typeof cheek;
}

// Both the original study and the species profiles use the same ring
// interpolation, seam normals, texture coordinates and skinning attributes.
export function surface(rig: ReturnType<typeof skeleton>, style?: SurfaceStyle) {
  const names = rig.rig.bones.map((b) => b.name);
  const seams: number[] = [];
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
  function loft(rows: Row[], tint: Tint, bind: Binding, n = 12, steps = 3, lateralAxis = 0) {
    const first = positions.length / 3;
    const count = steps * (rows.length - 1);
    // Measure distance along the centre line. Continuous cylindrical UVs
    // prevent the snout, throat and inner legs stretching on a frontal view.
    const trunk = tint === 'hide';
    const longLimb = tint === 'limb' && rows.length >= 8;
    const face = tint === 'skull' || tint === 'mandible';
    let wraps = 0;
    if (style && (trunk || longLimb || face)) {
      const radius = Math.max(...rows.map((row) => row[3]));
      wraps = Math.max(1, Math.round(5.4 * radius * style.frequency));
    } else if (trunk) wraps = 4;
    else if (face) wraps = tint === 'skull' ? 2 : 1;
    else if (longLimb) wraps = rows.length > 8 ? 2 : 1;
    const scale = style
      ? style.frequency * (face ? 1.34 : 1)
      : trunk
        ? 1.38
        : longLimb
          ? 1.64
          : face
            ? 1.55
            : 2.07;
    const stride = n + Number(wraps > 0);
    let distance = 0,
      prevX = rows[0][0],
      prevY = rows[0][1];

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
      const joint = typeof bind === 'function' ? bind(x, i / steps) : bind;
      distance += Math.hypot(x - prevX, y - prevY);
      prevX = x;
      prevY = y;
      if (wraps) seams.push(positions.length / 3, positions.length / 3 + n);
      for (let j = 0; j < stride; j++) {
        const a = (2 * j * PI) / n + (wraps ? PI : 0),
          up = cos(a),
          side = sin(a);
        const neck = band((x - 1.34) / 0.34);
        const ribs = band((x - 0.54) / 0.42);
        const flank = sin(6 * a + 1.2 * sin(5 * x) + 38 * x);
        // Narrow skin pleats cross the underside of the neck, widening over the ribs.
        const pleat = sin(53 * x - 3.6 * up + sin(7 * up + 8 * x));
        const longitudinal = trunk
          ? w *
            (0.055 * band((up - 0.76) / 0.095) -
              0.027 * band((up - 0.617) / 0.081) +
              0.029 * band((up + 0.29 + 0.12 * sin(distance * scale * 3)) / 0.113))
          : 0;
        const fold =
          longitudinal +
          (style
            ? trunk
              ? w * 0.015 * sin(34 * x * style.frequency + 4 * up + sin(7 * up + 5 * y))
              : 0
            : trunk
              ? neck * (0.009 * pleat - 0.009 * pleat ** 6) + 0.009 * ribs * flank
              : 0);
        const lat = face ? Math.sign(up) * abs(up) ** 0.71 : up;
        const px = x - d * lat * sin(angle),
          py =
            y +
            d *
              lat *
              cos(angle) *
              (trunk
                ? 1 +
                  0.052 * band(side / 0.149) * Math.max(0, up) +
                  0.014 * band((up + 0.89) / 0.081) * sin(23 * distance * scale)
                : 1);
        // Flatten the lips and keep a tall, shallow-sided maxilla.
        const lateral = face ? Math.sign(side) * abs(side) ** 0.48 : side;
        const contour = tint === 'skull' ? (style?.cheek ?? cheek)(px, py) : 0;
        const muscle =
          style && longLimb
            ? 0.074 * cos(3 * a + 2 * y * style.frequency)
            : longLimb
              ? 0.065 * cos(3 * a + 0.8 * y) * band((y - 1.8) / 0.42) +
                0.081 * cos(3 * a + 2 * y) * band((y - 0.88) / 0.27)
              : 0;
        // Tendon furrows follow each limb instead of the world axes.
        const tendon = longLimb
          ? band((abs(up) - 0.52 - 0.12 * sin(distance * scale * 4)) / 0.105)
          : 0;
        // The ribcage narrows at the ventral midline. Two bands of
        // epaxial muscle ease into the thin dorsal crest and tail.
        const rib = trunk
          ? 0.074 * band((up - 0.46) / 0.24) - 0.073 * band((up + 0.77) / 0.173)
          : 0;
        const pz = z + lateral * (w * (1 + muscle + rib - 0.055 * tendon) + fold + contour);

        const col = (style?.paint ?? paint)(tint, px, py, pz, up);
        if (longLimb) col.multiplyScalar(1 + 0.65 * muscle - 0.11 * tendon);
        if (trunk) col.multiplyScalar(1 + rib + fold * (style ? 2.5 / w : 5));
        const textured = typeof tint !== 'number';
        const u = wraps ? distance + 0.012 * sin(4 * a + 10 * distance) : px + 0.44 * pz;
        const v = wraps
          ? (wraps * j) / n + 0.046 * sin(3 * a + 6 * distance)
          : scale * (py + 0.28 * pz);
        // Rotate transverse sections about Y without reflecting triangle winding.
        if (lateralAxis) vertex(-lateralAxis * pz, py, lateralAxis * px, u * scale, v, col, joint);
        else vertex(px, py, pz, textured ? u * scale : 0, textured ? v : 0, col, joint);
        if (i > 0 && j < n) {
          const q = first + i * stride + j,
            r = first + i * stride + ((j + 1) % stride);
          indices.push(q - stride, r - stride, q, r - stride, r, q);
        }
      }
    }
    const end = first + count * stride;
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
  function finish() {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute(skin, 4));
    geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const normal = geometry.getAttribute('normal');
    // Soften the shoulder and hip insertions with the underlying ribcage
    // normal. Keep the sharply defined muscle bellies and mobile joints.
    if (!style)
      for (let i = 0; i < normal.count; i++) {
        const joint = names[skin[i * 4]];
        const x = positions[i * 3],
          y = positions[i * 3 + 1],
          z = positions[i * 3 + 2];
        const thigh = joint === 'hips' && names[skin[i * 4 + 1]].startsWith('thigh');
        const shoulder = joint.startsWith('arm');
        if (!thigh && !shoulder) continue;
        const fade = thigh ? smooth((y - 1.82) / 0.5) : smooth((y - 1.77) / 0.36);
        const dx = thigh ? (x - 0.1) * 0.31 : (x - 0.7) * 1.05,
          dy = (y - 1.99) * 1.15;
        const nx = normal.getX(i) * (1 - fade) + dx * fade;
        const ny = normal.getY(i) * (1 - fade) + dy * fade;
        const nz = normal.getZ(i) * (1 - fade) + z * 1.74 * fade;
        const len = Math.hypot(nx, ny, nz) || 1;
        normal.setXYZ(i, nx / len, ny / len, nz / len);
      }
    // The two seam vertices have different UVs but share a shading normal.
    for (let i = 0; i < seams.length; i += 2) {
      const a = seams[i],
        b = seams[i + 1];
      const x = normal.getX(a) + normal.getX(b),
        y = normal.getY(a) + normal.getY(b),
        z = normal.getZ(a) + normal.getZ(b);
      const length = Math.hypot(x, y, z) || 1;
      normal.setXYZ(a, x / length, y / length, z / length);
      normal.setXYZ(b, x / length, y / length, z / length);
    }
    return { geometry, ...rig };
  }
  return { loft, oval, finish };
}
