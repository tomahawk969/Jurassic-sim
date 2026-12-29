import { sides } from './motion';
import type { Profile } from './profiles';
import type { Loft, Oval, Row } from './sculpt';
const { sin, cos, PI, exp } = Math;
const bell = (x: number) => exp(-x * x);

// Sections running from the occiput to the premaxilla. At each section
// store crown height, lip line, chin and lateral radius relative to the nape.
const sections: Record<Profile['face'], number[][]> = {
  long: [
    [0, 0.31, -0.12, -0.34, 0.7],
    [0.14, 0.51, -0.136, -0.477, 1],
    [0.26, 0.426, -0.163, -0.437, 0.866],
    [0.38, 0.258, -0.208, -0.411, 0.584],
    [0.55, 0.144, -0.216, -0.398, 0.438],
    [0.71, 0.093, -0.194, -0.362, 0.373],
    [0.785, 0.08, -0.122, -0.319, 0.36],
    [0.88, 0.092, -0.209, -0.376, 0.475],
    [0.956, 0.07, -0.264, -0.361, 0.412],
    [1, -0.131, -0.261, -0.299, 0.161],
  ],
  hunter: [
    [0, 0.32, -0.12, -0.34, 0.61],
    [0.14, 0.52, -0.13, -0.48, 0.97],
    [0.32, 0.48, -0.16, -0.5, 1],
    [0.5, 0.414, -0.201, -0.46, 0.801],
    [0.73, 0.355, -0.236, -0.462, 0.714],
    [0.89, 0.309, -0.231, -0.411, 0.631],
    [0.973, 0.181, -0.21, -0.331, 0.48],
    [1, -0.087, -0.192, -0.219, 0.174],
  ],
  blade: [
    [0, 0.32, -0.12, -0.32, 0.68],
    [0.15, 0.52, -0.14, -0.458, 1],
    [0.29, 0.409, -0.15, -0.46, 0.856],
    [0.455, 0.268, -0.208, -0.423, 0.617],
    [0.67, 0.212, -0.25, -0.435, 0.503],
    [0.85, 0.146, -0.242, -0.415, 0.4],
    [0.971, 0.1, -0.282, -0.381, 0.229],
    [1, -0.172, -0.26, -0.3, 0.058],
  ],
  bill: [
    [0, 0.356, -0.121, -0.349, 0.621],
    [0.16, 0.552, -0.14, -0.493, 0.986],
    [0.32, 0.493, -0.208, -0.54, 0.987],
    [0.495, 0.298, -0.292, -0.569, 0.747],
    [0.676, 0.08, -0.367, -0.532, 0.545],
    [0.817, -0.133, -0.436, -0.56, 0.682],
    [0.945, -0.266, -0.459, -0.599, 0.896],
    [1, -0.381, -0.509, -0.553, 0.379],
  ],
  beak: [
    [0, 0.264, -0.09, -0.375, 0.731],
    [0.165, 0.469, -0.121, -0.519, 1],
    [0.339, 0.422, -0.19, -0.54, 0.994],
    [0.519, 0.277, -0.242, -0.519, 0.764],
    [0.73, 0.171, -0.297, -0.502, 0.521],
    [0.871, 0.059, -0.273, -0.453, 0.523],
    [0.965, -0.097, -0.33, -0.455, 0.307],
    [1, -0.303, -0.447, -0.47, 0.071],
  ],
  box: [
    [0, 0.275, -0.077, -0.314, 0.694],
    [0.17, 0.466, -0.132, -0.436, 0.959],
    [0.355, 0.59, -0.19, -0.473, 1],
    [0.513, 0.563, -0.232, -0.497, 0.928],
    [0.685, 0.202, -0.265, -0.491, 0.745],
    [0.853, 0.062, -0.302, -0.529, 0.731],
    [0.968, -0.017, -0.33, -0.543, 0.621],
    [1, -0.234, -0.349, -0.397, 0.228],
  ],
  peg: [
    [0, 0.322, -0.111, -0.336, 0.68],
    [0.16, 0.48, -0.14, -0.45, 0.978],
    [0.34, 0.419, -0.172, -0.469, 1],
    [0.52, 0.236, -0.239, -0.492, 0.67],
    [0.71, 0.047, -0.333, -0.521, 0.518],
    [0.86, -0.087, -0.407, -0.56, 0.607],
    [0.974, -0.139, -0.427, -0.59, 0.531],
    [1, -0.32, -0.45, -0.514, 0.201],
  ],
  leaf: [
    [0, 0.29, -0.101, -0.33, 0.691],
    [0.17, 0.474, -0.107, -0.462, 1],
    [0.34, 0.46, -0.176, -0.492, 0.941],
    [0.51, 0.292, -0.208, -0.483, 0.726],
    [0.72, 0.156, -0.263, -0.469, 0.611],
    [0.857, 0.123, -0.291, -0.471, 0.566],
    [0.964, 0.04, -0.247, -0.396, 0.404],
    [1, -0.106, -0.221, -0.251, 0.157],
  ],
};
export function facialPlan(p: Profile, id: string) {
  const [x, y, l, h, w, angle] = p.head;
  const c = cos((angle * PI) / 180),
    s = sin((angle * PI) / 180);
  const pos = (u: number, v: number) =>
    [x + l * u * c - h * v * s, y + l * u * s + h * v * c] as const;
  const local = (a: number, b: number) =>
    [((a - x) * c + (b - y) * s) / l, ((b - y) * c - (a - x) * s) / h] as const;
  const long = p.face === 'long',
    blade = long || p.face === 'blade',
    hunter = blade || p.face === 'hunter',
    bill = p.face === 'bill';
  const eye = blade ? 0.221 : p.face === 'box' ? 0.192 : 0.269,
    ey = blade ? 0.199 : 0.172;
  const nose = long ? 0.461 : bill ? 0.62 : p.face === 'box' ? 0.718 : 0.839;
  const shape = sections[p.face].map(([u, top, lip, base, w]) => {
    if (id === 'ankylosaurus')
      return [u, top * 0.77, lip, base * 0.92, w * (1 + 0.63 * bell((u - 0.804) / 0.25))];
    if (id === 'stegosaurus')
      return [u, top * 0.83, lip + 0.062 * u, base + 0.084 * u, w * (1 - 0.25 * u)];
    if (id === 'triceratops')
      return [
        u,
        top + 0.076 * bell((u - 0.627) / 0.223),
        lip,
        base - 0.132 * bell((u - 0.29) / 0.233),
        w,
      ];
    if (id === 'postosuchus')
      return [
        u,
        top - 0.092 * u,
        lip + 0.066 * bell((u - 0.58) / 0.14),
        base + 0.063 * u,
        w * (1 - 0.33 * u),
      ];
    if (id === 'herrerasaurus')
      return [
        u,
        top - 0.154 * bell((u - 0.708) / 0.228),
        lip + 0.031 * sin(u * 8),
        base + 0.076 * u,
        w * (1 - 0.268 * u),
      ];
    if (bill)
      return [
        u,
        top + 0.043 * bell((u - 0.5) / 0.11),
        lip,
        base,
        w * (1 + 0.201 * bell((u - 0.92) / 0.126)),
      ];
    if (p.face === 'hunter' && l > 1)
      return [
        u,
        top + 0.08 * bell((u - 0.271) / 0.108) - 0.076 * bell((u - 0.564) / 0.139),
        lip - 0.04 * bell((u - 0.694) / 0.155),
        base - 0.103 * bell((u - 0.312) / 0.186),
        w * (1 + 0.093 * bell((u - 0.228) / 0.172) - 0.17 * bell((u - 0.493) / 0.118)),
      ];
    if (p.face === 'blade' && l > 0.3)
      return [
        u,
        top - 0.046 * bell((u - 0.6) / 0.264),
        lip + 0.047 * bell((u - 0.722) / 0.081),
        base + 0.039 * bell((u - 0.448) / 0.353),
        w,
      ];
    return [u, top, lip, base, w];
  });
  function section(u: number, k: number) {
    const j = Math.max(
      1,
      shape.findIndex((r) => r[0] >= u),
    );
    const a = shape[j - 1],
      b = shape[j];
    return a[k] + ((b[k] - a[k]) * (u - a[0])) / (b[0] - a[0]);
  }
  const cheek = (a: number, b: number) => {
    const [u, v] = local(a, b);
    return (
      w *
      (-0.097 * bell((u - eye) / 0.093) * bell((v - ey) / 0.127) +
        0.067 * bell((u - eye) / 0.173) * bell((v + 0.061) / 0.078) -
        0.086 * bell((u - 0.52) / 0.124) * bell((v - 0.042) / 0.128) -
        0.049 * bell((u - 0.106) / 0.064) * bell((v - 0.219) / 0.129))
    );
  };
  function sculptHead(loft: Loft, oval: Oval, id: string) {
    const row = (u: number, v: number, r: number, d: number, z = 0, t = 0): Row => [
      ...pos(u, v),
      h * r,
      w * d,
      w * z,
      angle + t,
    ];
    const upper: Row[] = [],
      lower: Row[] = [];
    for (const [u, top, seam, chin, depth] of shape) {
      upper.push(row(u, (top + seam) / 2, (top - seam) / 2, depth));
      lower.push(row(u - 0.008, (chin + seam) / 2, (seam - chin) / 2, depth * 0.925));
    }
    if (long)
      loft(
        [
          row(0.22, 0.406, 0.014, 0.034),
          row(0.309, 0.384, 0.114, 0.087),
          row(0.39, 0.278, 0.089, 0.053),
          row(0.52, 0.14, 0.008, 0.012),
        ],
        'brow',
        'head',
        14,
        4,
      );
    loft(upper, 'skull', 'head', 36, 5);
    loft(lower, 'mandible', 'jaw', 24, 4);
    const mouth = shape
      .slice(0, -1)
      .map(([u, , v]) => row(u * 0.963, v, 0.054, 0.447 * section(u, 4)));
    loft(mouth, 0x37191a, 'head', 12, 3);
    loft(
      mouth.map(([a, b, r, d, z, t]) => [a, b - h * 0.044, r * 0.93, d * 0.89, z, t]),
      0x713834,
      'jaw',
      10,
      3,
    );
    const widthAt = (u: number, v: number) => {
      const seam = section(u, 2),
        top = section(u, 1);
      const q = Math.abs((2 * (v - seam)) / (top - seam) - 1);
      return section(u, 4) * Math.max(0.001, 1 - q ** (2 / 0.71)) ** 0.24 + cheek(...pos(u, v)) / w;
    };
    for (const side of sides) {
      const lip: Row[] = [],
        line: Row[] = [],
        chin: Row[] = [];
      for (let k = 0; k <= 26; k++) {
        const u = 0.166 + (0.814 * k) / 26,
          seam = section(u, 2),
          r = section(u, 4);
        lip.push(row(u, seam + 0.045, 0.041, 0.08, side * r * 0.811));
        line.push(row(u, seam + 0.001, 0.017, 0.075, side * r * 0.771));
        chin.push(row(u - 0.009, seam - 0.032, 0.028, 0.061, side * r * 0.737));
      }
      loft(lip, 'muzzle', 'head', 8, 2);
      loft(line, 0x221915, 'head', 7, 2);
      loft(chin, 'chin', 'jaw', 8, 2);
      const e = side * widthAt(eye, ey);
      const size = h * (blade ? 0.096 : hunter ? 0.069 : 0.078);
      // A rimmed auditory opening and malar ridge behind and below the eye.
      const earU = eye - 0.134,
        earV = ey - 0.082,
        earZ = side * w * widthAt(earU, earV);
      oval(
        ...pos(earU, earV),
        earZ,
        size * 0.72,
        size * 0.412,
        size * 0.24,
        0x473621,
        'head',
        angle + 51,
      );
      oval(
        ...pos(earU, earV),
        earZ + side * size * 0.147,
        size * 0.518,
        size * 0.253,
        size * 0.148,
        0x1d1b12,
        'head',
        angle + 51,
      );
      const ridge: Row[] = [];
      for (let i = 0; i <= 9; i++) {
        const t = i / 9,
          u = eye - 0.103 + 0.336 * t,
          v = ey - 0.156 - 0.062 * t + 0.034 * sin(t * Math.PI);
        const r = 0.008 + 0.033 * sin(Math.PI * t);
        ridge.push(row(u, v, r, r * 1.16, side * (widthAt(u, v) - 0.012)));
      }
      loft(ridge, 'muzzle', 'head', 10, 2);
      if (hunter) {
        const contour: Row[] = [];
        for (let i = 0; i <= 12; i++) {
          const u = 0.254 + (0.604 * i) / 12,
            r = 0.008 + 0.034 * sin((Math.PI * i) / 12);
          contour.push(row(u, section(u, 1) - 0.028, r, r * 2.24, side * section(u, 4) * 0.44));
        }
        loft(contour, 'muzzle', 'head', 9, 3);
      }
      const [ex, eyy] = pos(eye, ey);
      const ball = (
        z: number,
        a: number,
        b: number,
        d: number,
        color: number,
        joint: string,
        n = 14,
      ) => {
        oval(
          ex,
          eyy,
          w * e + size * z * side,
          size * a,
          size * b,
          size * d,
          color,
          joint,
          angle,
          n,
        );
      };
      const pupil = 'eye' + side;
      ball(0.025, 1.35, 1.02, 0.54, 0x211712, pupil);
      ball(0.445, 0.724, 0.724, 0.209, hunter ? 0xcc852c : 0x98521d, pupil, 18);
      ball(0.614, 0.423, 0.457, 0.101, 0x0a0e0c, pupil);
      oval(
        ex + 0.24 * size,
        eyy + 0.26 * size,
        w * e + size * 0.717 * side,
        0.129 * size,
        0.13 * size,
        0.052 * size,
        0xfff6cd,
        pupil,
        0,
        8,
      );
      for (const sign of sides) {
        const rim: Row[] = [],
          fold: Row[] = [];
        for (let i = 0; i <= 12; i++) {
          const t = i / 12,
            curve = sin(PI * t);
          const u = eye + (2.86 * (t - 0.5) * size) / l;
          const v = ey + ((sign * 0.577 * curve - 0.175 * (t - 0.5)) * size) / h;
          const z = e + ((side * size) / w) * (0.612 * curve - 0.104);
          rim.push(row(u, v, (0.127 * size) / h, (0.189 * size) / w, z));
          fold.push(
            row(
              u - 0.006,
              v + ((sign * size) / h) * 0.33,
              (0.36 * size) / h,
              (0.45 * size) / w,
              z - side * 0.042,
            ),
          );
        }
        loft(rim, 0x2c2016, pupil, 8, 2);
        loft(fold, 'lid', [pupil, 'head', 0.37], 10, 2);
      }
      const nv = section(nose, 1) * 0.62 + section(nose, 2) * 0.38;
      const span = side * w * widthAt(nose, nv);
      const [nx, ny] = pos(nose, nv);
      const r = h * (bill ? 0.072 : 0.046);
      oval(nx, ny, span, r * 1.81, r * 1.17, r * 0.68, 'muzzle', 'head', angle + 15);
      oval(
        nx,
        ny,
        span + side * 0.53 * r,
        r * 1.31,
        r * 0.659,
        r * 0.308,
        0x241c14,
        'head',
        angle + 15,
      );
      oval(
        nx,
        ny,
        span + side * 0.746 * r,
        r * 0.86,
        r * 0.419,
        r * 0.187,
        0x100e0a,
        'head',
        angle + 15,
      );
      if (hunter) {
        loft(
          [
            row(0.072, 0.298, 0.011, 0.024, 0.72 * side),
            row(0.19, 0.323, blade ? 0.054 : 0.093, 0.183, 0.807 * side),
            row(0.32, 0.303, blade ? 0.047 : 0.091, 0.162, (blade ? 0.69 : 0.858) * side),
            row(0.407, 0.226, 0.006, 0.04, 0.578 * side),
          ],
          'brow',
          'head',
          14,
          4,
        );
        for (let j = 0; j < 13; j++) {
          const u = 0.355 + j * 0.0485,
            v = section(u, 2),
            z = side * section(u, 4);
          const depth = long
            ? 0.079 + 0.103 * bell((u - 0.89) / 0.068) + 0.045 * sin(j * 3) ** 2
            : 0.074 + 0.068 * sin((PI * j) / 13) + 0.027 * sin(j * 7) ** 2;
          loft(
            [
              row(u, v + 0.059, long ? 0.011 : 0.018, 0.067, z * 0.58, -90),
              row(u, v - 0.023, long ? 0.009 : 0.016, 0.049, z * 0.58, -93),
              row(u - (long ? 0.004 : 0.014), v - depth, 0.001, 0.003, z * 0.56, -114),
            ],
            0xe6d3ab,
            'head',
            8,
            3,
          );
          loft(
            [
              row(u - 0.02, v - 0.043, 0.014, 0.051, z * 0.457, 90),
              row(u - 0.02, v + 0.005, 0.011, 0.039, z * 0.457, 93),
              row(u - 0.033, v + 0.067, 0.001, 0.002, z * 0.458, 108),
            ],
            0xd5bc91,
            'jaw',
            7,
            2,
          );
          oval(
            ...pos(u, v + 0.089 + 0.009 * sin(15 * j)),
            z * w * 0.909,
            h * 0.008,
            h * 0.009,
            h * 0.007,
            0x3e3122,
            'head',
            0,
            6,
          );
        }
      }
      if (id === 'triceratops') {
        loft(
          [
            row(0.166, 0.231, 0.129, 0.214, 0.649 * side, 41),
            row(0.251, 0.428, 0.151, 0.244, 0.717 * side, 48),
            row(0.44, 0.741, 0.105, 0.17, 0.832 * side, 42),
            row(0.604, 0.943, 0.077, 0.124, 0.989 * side, 42),
            row(0.802, 1.237, 0.002, 0.003, 1.137 * side, 58),
          ],
          'crest',
          'head',
          18,
          5,
        );
      }
      if (id === 'ankylosaurus') {
        for (const j of sides)
          loft(
            [
              row(0.198, 0.183 * j, 0.144, 0.222, 0.807 * side, 152),
              row(0.039, 0.241 * j, 0.155, 0.217, 1.003 * side, 159),
              row(-0.179, 0.477 * j, 0.004, 0.006, 1.26 * side, 158),
            ],
            'crest',
            'head',
            11,
            3,
          );
      }
    }
    if (id === 'triceratops') {
      // Broad, backward flaring parietal shield with a raised scalloped rim.
      loft(
        [
          row(0.119, 0.042, 0.245, 0.754, 0, 103),
          row(-0.091, 0.364, 0.219, 1.297, 0, 122),
          row(-0.362, 0.579, 0.158, 1.603, 0, 131),
          row(-0.542, 0.715, 0.119, 1.413, 0, 135),
          row(-0.652, 0.815, 0.067, 1.113, 0, 137),
          row(-0.716, 0.874, 0.027, 0.23, 0, 138),
        ],
        'brow',
        'head',
        38,
        4,
      );
      for (let j = -6; j <= 6; j++) {
        const t = j / 6,
          u = -0.69 + 0.281 * t * t,
          v = 0.85 - 0.238 * t * t;
        loft(
          [
            row(u + 0.041, v - 0.087, 0.087, 0.147, 1.384 * t, 116),
            row(u - 0.012, v + 0.032, 0.059, 0.107, 1.516 * t, 117),
            row(u - 0.057, v + 0.093, 0.002, 0.005, 1.65 * t, 129),
          ],
          'crest',
          'head',
          9,
          2,
        );
      }
      loft(
        [
          row(0.724, 0.05, 0.106, 0.264, 0, 78),
          row(0.761, 0.212, 0.096, 0.209, 0, 79),
          row(0.766, 0.444, 0.004, 0.005, 0, 94),
        ],
        'crest',
        'head',
        14,
        4,
      );
    }
    if (id === 'parasaurolophus') {
      loft(
        [
          row(0.467, 0.296, 0.048, 0.183, 0, 159),
          row(0.299, 0.482, 0.148, 0.402, 0, 168),
          row(0.039, 0.603, 0.196, 0.419, 0, 175),
          row(-0.404, 0.58, 0.149, 0.351, 0, 187),
          row(-0.921, 0.335, 0.114, 0.304, 0, 193),
          row(-1.167, 0.207, 0.084, 0.248, 0, 193),
          row(-1.229, 0.17, 0.013, 0.051, 0, 193),
        ],
        'brow',
        'head',
        20,
        5,
      );
    }
  }
  return { pos, local, cheek, sculptHead, eyePos: pos(eye, ey) };
}
