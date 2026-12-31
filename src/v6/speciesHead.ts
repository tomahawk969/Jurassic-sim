import { sides } from './motion';
import type { Profile } from './profiles';
import type { Loft, Oval, Row, Jaws, Cornea } from './sculpt';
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
  const rex = id === 'tyrannosaurus';
  const eye = blade ? 0.221 : p.face === 'box' ? 0.192 : rex ? 0.306 : 0.269,
    ey = blade ? 0.199 : rex ? 0.222 : 0.172;
  const nose = long ? 0.461 : bill ? 0.62 : p.face === 'box' ? 0.718 : 0.839;
  // Broad postorbital table, straight upper maxilla, deep rear mandible.
  // Extra stations at the premaxilla preserve the square front in profile.
  const tyrant = [
    [0, 0.33, -0.101, -0.32, 0.78],
    [0.118, 0.442, -0.096, -0.449, 1.024],
    [0.228, 0.43, -0.091, -0.506, 1.091],
    [0.308, 0.417, -0.118, -0.523, 1.01],
    [0.38, 0.445, -0.153, -0.507, 0.868],
    [0.483, 0.384, -0.205, -0.478, 0.728],
    [0.656, 0.342, -0.242, -0.461, 0.644],
    [0.812, 0.316, -0.258, -0.482, 0.627],
    [0.919, 0.265, -0.234, -0.455, 0.571],
    [0.977, 0.163, -0.215, -0.377, 0.441],
    [1, -0.118, -0.209, -0.242, 0.145],
  ];
  const shape = (rex ? tyrant : sections[p.face]).map(([u, top, lip, base, w]) => {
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
        top + (id === 'edmontosaurus' ? 0.118 : 0.06) * bell((u - 0.55) / 0.19),
        lip,
        base,
        w * (1 + 0.41 * bell((u - 0.92) / 0.126)),
      ];
    if (p.face === 'box' || p.face === 'peg')
      return [
        u,
        top + (p.face === 'box' ? 0.086 : 0.046) * bell((u - 0.39) / 0.18),
        lip + 0.044 * bell((u - 0.62) / 0.15),
        base + 0.052 * u,
        w * (1 + (p.face === 'peg' ? 0.34 : 0.11) * bell((u - 0.88) / 0.17)),
      ];
    if (p.face === 'leaf')
      return [
        u,
        top - 0.092 * bell((u - 0.29) / 0.2),
        lip - 0.041 * u,
        base + 0.029 * u,
        w * (1 - 0.23 * u),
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
    // Invert the same cubic used by the loft so lids and lips follow
    // the curved silhouette even between unequally spaced stations.
    const prev = shape[Math.max(0, j - 2)],
      next = shape[Math.min(shape.length - 1, j + 1)];
    const at = (i: number, t: number) =>
      a[i] +
      0.5 *
        t *
        (b[i] -
          prev[i] +
          t *
            (2 * prev[i] -
              5 * a[i] +
              4 * b[i] -
              next[i] +
              t * (3 * (a[i] - b[i]) + next[i] - prev[i])));
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (at(0, mid) < u) lo = mid;
      else hi = mid;
    }
    return at(k, (lo + hi) / 2);
  }
  const cheek = (a: number, b: number) => {
    const [u, v] = local(a, b);
    return (
      w *
      (-0.124 * bell((u - eye) / 0.073) * bell((v - ey) / 0.078) +
        0.094 * bell((u - eye - 0.082 + 0.11 * (v - ey)) / 0.035) * bell((v - ey) / 0.155) +
        0.093 * bell((u - eye + 0.077) / 0.049) * bell((v - ey + 0.012) / 0.129) +
        0.089 * bell((u - eye) / 0.173) * bell((v + 0.061) / 0.078) -
        (hunter ? 0.186 : 0.115) * bell((u - 0.54) / 0.129) * bell((v - 0.042) / 0.128) -
        0.049 * bell((u - 0.106) / 0.064) * bell((v - 0.219) / 0.129))
    );
  };
  function sculptHead(loft: Loft, oval: Oval, jaws: Jaws, cornea: Cornea, id: string) {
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
    const gape = hunter ? (blade ? 0.281 : 0.335) : bill ? 0.61 : 0.528;
    jaws(upper, lower, gape);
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
        const u = gape - 0.066 + ((1.046 - gape) * k) / 26,
          seam = section(u, 2),
          r = section(u, 4);
        lip.push(row(u, seam + 0.032, 0.031, 0.074 * r, side * r * 0.808));
        line.push(row(u, seam + 0.001, 0.01, 0.075 * r, side * r * 0.777));
        chin.push(row(u - 0.009, seam - 0.021, 0.021, 0.068 * r, side * r * 0.735));
      }
      loft(lip, 'muzzle', 'head', 8, 2);
      loft(line, 0x221915, 'head', 7, 2);
      loft(chin, 'chin', 'jaw', 8, 2);
      const e = side * (widthAt(eye, ey) + (rex ? 0.092 : 0.053));
      const size = h * (blade ? 0.083 : rex ? 0.055 : hunter ? 0.058 : bill ? 0.071 : 0.061);
      // Soft tissue over the orbit runs back into the temple.
      const brow: Row[] = [];
      for (let i = 0; i <= 14; i++) {
        const t = i / 14,
          u = eye - 0.13 + 0.256 * t;
        const arc = sin(PI * t);
        const v = ey + (size / h) * (0.71 + 0.68 * arc - 0.46 * t);
        const rise = (0.16 + arc) * size;
        brow.push(row(u, v, (rise * 0.65) / h, (rise * 0.86) / w, side * (widthAt(u, v) - 0.024)));
      }
      loft(brow, 'muzzle', 'head', 12, 2);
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
      const pupil = 'eye' + side;
      oval(
        ex,
        eyy,
        w * e + 0.025 * size * side,
        size * 1.32,
        size * 0.84,
        size * 0.54,
        0x191511,
        pupil,
        angle,
        16,
      );
      cornea(
        ex,
        eyy,
        w * e + size * 0.796 * side,
        size * 0.712,
        hunter ? 0xc7893b : 0x995b23,
        pupil,
        rex ? 0.58 : hunter ? 0.28 : 0.085,
      );
      for (const sign of sides) {
        const rim: Row[] = [],
          fold: Row[] = [];
        for (let i = 0; i <= 12; i++) {
          const t = i / 12,
            curve = sin(PI * t);
          const u = eye + (2.86 * (t - 0.5) * size) / l;
          const v = ey + ((sign * 0.507 * curve - 0.31 * (t - 0.5)) * size) / h;
          const z = e + ((side * size) / w) * (0.71 * curve - 0.082);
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
        loft(fold, 'muzzle', [pupil, 'head', 0.37], 10, 2);
      }
      const nv = section(nose, 1) * 0.62 + section(nose, 2) * 0.38;
      const span = side * w * widthAt(nose, nv);
      const [nx, ny] = pos(nose, nv);
      const r = h * (bill ? 0.078 : 0.041);
      oval(
        nx,
        ny,
        span,
        r * (bill ? 3.3 : 2.25),
        r * 1.16,
        r * 0.68,
        'muzzle',
        'head',
        angle + (bill ? -24 : 12),
      );
      oval(
        nx,
        ny,
        span + side * 0.53 * r,
        r * 1.31,
        r * 0.659,
        r * 0.308,
        0x241c14,
        'head',
        angle + (bill ? -24 : 12),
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
        angle + (bill ? -24 : 12),
      );
      if (bill || p.face === 'beak') {
        // Sharpen the horn sheath at the cutting edge. Hadrosaurs
        // flare laterally, ceratopsians hook down over the lower beak.
        const edge: Row[] = [];
        for (let i = 0; i <= 10; i++) {
          const u = (bill ? 0.765 : 0.731) + ((bill ? 0.231 : 0.265) * i) / 10;
          const v = section(u, 2);
          const r = section(u, 4),
            q = sin((i / 10) * PI);
          edge.push(row(u, v + 0.022, 0.015 + 0.024 * q, r * (0.095 + q * 0.079), side * r * 0.85));
        }
        loft(edge, 'chin', 'head', 12, 2);
      }
      if (hunter) {
        // The postorbital boss sits behind the orbit in the deep skull.
        // Slender hunters carry a low ridge along the nasal instead.
        const boss: Row[] = rex
          ? [
              row(0.094, 0.281, 0.032, 0.094, 0.698 * side),
              row(0.152, 0.347, 0.071, 0.178, 0.835 * side),
              row(0.219, 0.373, 0.095, 0.184, 0.907 * side),
              row(0.254, 0.377, 0.102, 0.162, 0.939 * side),
              row(0.305, 0.354, 0.064, 0.138, 0.889 * side),
              row(0.379, 0.328, 0.042, 0.158, 0.727 * side),
              row(0.453, 0.286, 0.016, 0.059, 0.55 * side),
            ]
          : [
              row(0.072, 0.298, 0.011, 0.024, 0.72 * side),
              row(0.19, 0.323, blade ? 0.054 : 0.076, 0.183, 0.807 * side),
              row(0.32, 0.303, blade ? 0.047 : 0.069, 0.162, (blade ? 0.69 : 0.858) * side),
              row(0.407, 0.226, 0.006, 0.04, 0.578 * side),
            ];
        loft(boss, 'brow', 'head', 16, 4);
        // Short teeth wrap around the premaxilla instead of leaving
        // a toothless gap at the front of the upper arcade.
        const count = blade ? 2 : 4;
        for (let j = 0; j < count; j++) {
          const f = (j + 0.5) / count;
          const u = 0.989 - 0.033 * f * f;
          const v = section(u, 2);
          const z = side * f * section(0.957, 4) * 0.739;
          const size = (long ? 0.119 : 0.082) * (1 + 0.27 * f);
          const r = (section(0.957, 4) * 0.283) / count;
          loft(
            [
              row(u - 0.004, v + 0.043, 0.014, r, z, -90),
              row(u, v + 0.001, 0.013, r * 0.89, z, -90),
              row(u - 0.002, v - size * 0.57, 0.009, r * 0.55, z * 0.98, -98),
              row(u - 0.013, v - size, 0.001, 0.002, z * 0.95, -111),
            ],
            0xcbb68e,
            'head',
            8,
            2,
          );
        }
        for (let j = 0; j < 13; j++) {
          const u = 0.348 + j * 0.049,
            v = section(u, 2),
            z = side * section(u, 4);
          const depth = long
            ? 0.079 + 0.103 * bell((u - 0.89) / 0.068) + 0.045 * sin(j * 3) ** 2
            : (0.073 + 0.072 * sin((PI * j) / 13)) * (j === 3 || j === 9 ? 0.58 : 1);
          loft(
            [
              row(u, v + 0.059, long ? 0.011 : 0.018, 0.067, z * 0.695, -90),
              row(u, v - 0.023, long ? 0.009 : 0.016, 0.049, z * 0.695, -93),
              row(u - (long ? 0.004 : 0.014), v - depth, 0.001, 0.003, z * 0.67, -114),
            ],
            0xbda680,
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
            0xbaa67d,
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
            row(0.178, 0.299, 0.157, 0.257, 0.706 * side, 41),
            row(0.261, 0.482, 0.154, 0.266, 0.841 * side, 48),
            row(0.397, 0.742, 0.11, 0.19, 0.976 * side, 42),
            row(0.574, 1.009, 0.071, 0.127, 1.108 * side, 42),
            row(0.83, 1.29, 0.002, 0.003, 1.314 * side, 58),
          ],
          'crest',
          'head',
          24,
          6,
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
        48,
        6,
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
          14,
          4,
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
        28,
        7,
      );
    }
  }
  return { pos, local, cheek, sculptHead, eyePos: pos(eye, ey) };
}
