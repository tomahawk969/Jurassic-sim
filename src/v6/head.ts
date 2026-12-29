import type { Loft, Oval, Row } from './sculpt';
import { sides } from './motion';

const { cos, sin, PI, exp } = Math;
const bump = (x: number) => exp(-x * x);
export const mouth = (x: number) =>
  2.416 +
  0.037 * bump((x - 1.905) / 0.156) -
  0.022 * bump((x - 2.552) / 0.13) +
  0.009 * bump((x - 2.275) / 0.1);
export const breadth = (x: number) =>
  0.234 -
  0.119 * (x - 1.98) +
  0.014 * bump((x - 1.92) / 0.125) -
  0.013 * bump((x - 2.305) / 0.108) -
  0.015 * bump((x - 2.67) / 0.049);

// Ridges and depressions are sculpted in the skull surface rather than
// outlined. Keep the orbit, jugal and narial fossa in the same local frame.
export function cheek(x: number, y: number) {
  const orbit = bump((x - 2.025) / 0.087) * bump((y - 2.68) / 0.061);
  const temporal = bump((x - 1.869) / 0.098) * bump((y - 2.707) / 0.085);
  const jugal = bump((x - 2.014) / 0.144) * bump((y - 2.55 + 0.08 * (x - 2)) / 0.046);
  const maxilla = bump((x - 2.318) / 0.146) * bump((y - 2.616 + 0.16 * (x - 2.31)) / 0.074);
  const nasal = bump((x - 2.58) / 0.067) * bump((y - 2.626) / 0.036);
  const bar = bump((x - 2.125 + 0.28 * (y - 2.67)) / 0.027) * bump((y - 2.665) / 0.107);
  return (
    0.014 * bar + 0.017 * jugal - 0.024 * orbit - 0.016 * temporal - 0.025 * maxilla - 0.022 * nasal
  );
}

export function skull(loft: Loft, oval: Oval) {
  // Upper jaw sections follow the curved tooth row. The rostrum is
  // narrow in plan view with a high nasal bridge and a blunt premaxilla.
  const upper: Row[] = [],
    lower: Row[] = [];
  for (const [x, top, base, ratio] of [
    [1.64, 2.79, 2.355, 0.47],
    [1.749, 2.87, 2.293, 0.82],
    [1.838, 2.896, 2.232, 0.975],
    [1.914, 2.855, 2.229, 1],
    [2.014, 2.813, 2.231, 1],
    [2.106, 2.809, 2.258, 1],
    [2.2, 2.814, 2.283, 1],
    [2.306, 2.743, 2.294, 1],
    [2.43, 2.72, 2.281, 1],
    [2.531, 2.711, 2.251, 1],
    [2.61, 2.702, 2.258, 1],
    [2.671, 2.679, 2.273, 0.91],
    [2.709, 2.629, 2.317, 0.71],
    [2.735, 2.552, 2.38, 0.39],
    [2.739, 2.473, 2.41, 0.075],
  ]) {
    const seam = mouth(x);
    const width = breadth(x) * ratio;
    upper.push([x, (top + seam) / 2, (top - seam) / 2, width]);
    lower.push([x - 0.016, (base + seam) / 2, (seam - base) / 2, width * 0.94]);
  }
  loft(upper, 'skull', 'head', 48, 4);
  loft(lower, 'mandible', 'jaw', 28, 3);
  // Upper palate, muscular tongue and the membrane at the corner of the gape.
  oval(2.296, 2.445, 0, 0.398, 0.042, 0.131, 0x351818, 'head');
  oval(2.292, 2.391, 0, 0.365, 0.044, 0.113, 0x492222, 'jaw', -4);
  for (const s of sides) {
    const ridge: Row[] = [],
      lip: Row[] = [],
      chin: Row[] = [];
    for (let i = 0; i <= 19; i++) {
      const t = i / 19,
        x = 1.901 + t * 0.808,
        y = mouth(x);
      const w = breadth(x) * (1 - 0.27 * t ** 15),
        r = 0.45 + 0.55 * sin(PI * t) ** 0.35;
      ridge.push([x, y + 0.027, 0.023 * r, 0.02 * r, s * w * 0.847]);
      lip.push([x, y + 0.004, 0.009 * r, 0.012 * r, s * w * 0.796]);
      chin.push([x - 0.009, y - 0.014, 0.016 * r, 0.014 * r, s * w * 0.788]);
    }
    loft(ridge, 'muzzle', 'head', 10, 2);
    loft(lip, 0x211911, 'head', 8, 2);
    loft(chin, 'chin', 'jaw', 10, 2);
    loft(
      [
        [1.88, 2.45, 0.021, 0.011, s * 0.158],
        [2.004, 2.435, 0.021, 0.014, s * 0.162],
        [2.136, 2.401, 0.02, 0.014, s * 0.121],
        [2.181, 2.395, 0.007, 0.009, s * 0.13],
      ],
      0x311c15,
      (_, t) => ['head', 'jaw', 0.37 + 0.1 * t],
      10,
      3,
    );

    // Lacrimal crest above and in front of the eye, swept back into the brow.
    loft(
      [
        [1.803, 2.75, 0.012, 0.012, s * 0.145],
        [1.899, 2.771, 0.038, 0.044, s * 0.174],
        [1.995, 2.766, 0.042, 0.05, s * 0.192],
        [2.07, 2.792, 0.06, 0.051, s * 0.189],
        [2.135, 2.79, 0.082, 0.051, s * 0.172],
        [2.184, 2.769, 0.069, 0.046, s * 0.147],
        [2.276, 2.744, 0.041, 0.04, s * 0.107],
        [2.386, 2.72, 0.018, 0.022, s * 0.091],
      ],
      'brow',
      'head',
      18,
      4,
    );
    loft(
      [
        [2.035, 2.799, 0.021, 0.023, s * 0.206],
        [2.076, 2.846, 0.074, 0.035, s * 0.199],
        [2.102, 2.884, 0.079, 0.036, s * 0.192],
        [2.123, 2.903, 0.078, 0.035, s * 0.186],
        [2.158, 2.854, 0.069, 0.041, s * 0.169],
        [2.199, 2.794, 0.034, 0.03, s * 0.152],
      ],
      'crest',
      'head',
      14,
      4,
    );
    // Raised jugal and narrow external ear opening behind the orbit.
    loft(
      [
        [1.811, 2.502, 0.019, 0.012, 0.216 * s],
        [1.953, 2.529, 0.045, 0.027, 0.228 * s],
        [2.084, 2.558, 0.034, 0.022, 0.222 * s],
        [2.205, 2.535, 0.009, 0.008, 0.186 * s],
      ],
      'muzzle',
      'head',
      12,
      4,
    );
    oval(1.853, 2.679, 0.223 * s, 0.046, 0.029, 0.014, 0x34271d, 'head', 54);
    oval(1.853, 2.679, 0.234 * s, 0.031, 0.018, 0.008, 0x14130e, 'head', 54);
    // Deep-set eye. The eyelids follow the blink joint at the rim but
    // blend back into the immobile socket away from the opening.
    const eye = 'eye' + s,
      iris = 'iris' + s;
    oval(2.025, 2.68, s * 0.218, 0.067, 0.044, 0.03, 0x151209, eye, 0, 16);
    oval(2.032, 2.68, s * 0.238, 0.032, 0.032, 0.016, 0xe5a035, iris, 0, 18);
    oval(2.035, 2.681, s * 0.251, 0.018, 0.018, 0.005, 0x090d0b, iris, 0, 16);
    oval(2.044, 2.692, s * 0.255, 0.005, 0.004, 0.002, 0xfff8d6, iris, 0, 8);
    oval(2.02, 2.67, s * 0.253, 0.002, 0.0015, 0.0015, 0xb99861, iris, 0, 6);
    for (const dir of [-1, 1]) {
      const margin: Row[] = [],
        pad: Row[] = [],
        crease: Row[] = [];
      for (let k = 0; k <= 10; k++) {
        const t = k / 10,
          curve = sin(PI * t),
          x = 1.951 + 0.141 * t;
        const y = 2.676 - 0.008 * (t - 0.5) + dir * (dir > 0 ? 0.027 : 0.023) * curve;
        const z = 0.223 + 0.014 * curve + 0.01 * (1 - t);
        margin.push([x, y, 0.005, 0.009, z * s]);
        pad.push([
          x,
          y + dir * (0.009 + 0.005 * curve),
          0.013 + 0.003 * curve,
          0.018,
          s * (z - 0.011),
        ]);
        crease.push([x - 0.015, y + dir * (0.022 + 0.009 * curve), 0.005, 0.009, s * (z - 0.014)]);
      }
      loft(margin, 0x231e13, eye, 8, 2);
      loft(pad, 'lid', [eye, 'head', 0.35], 10, 2);
      loft(crease, 'muzzle', 'head', 8, 2);
    }
    // Raised rim around the external naris and a recessed nostril.
    oval(2.582, 2.628, s * 0.136, 0.063, 0.033, 0.018, 'muzzle', 'head', 17, 16);
    oval(2.582, 2.626, s * 0.149, 0.044, 0.019, 0.008, 0x211c11, 'head', 17, 16);
    oval(2.586, 2.628, s * 0.154, 0.031, 0.012, 0.005, 0x0e0d09, 'head', 17, 12);
    // Short, closely set premaxillary teeth continue around the tip.
    for (let j = 0; j < 3; j++) {
      const x = 2.706 - 0.009 * j * j,
        z = s * (0.014 + 0.027 * j);
      loft(
        [
          [x, 2.441, 0.015, 0.012, z, -90],
          [x + 0.003, 2.405, 0.012, 0.01, z, -94],
          [x - 0.008, 2.364 - 0.006 * j, 0.001, 0.001, z, -110],
        ],
        0xdcca9f,
        'head',
        7,
        2,
      );
    }
    for (let i = 0; i < 14; i++) {
      const u = i / 13,
        x = 2.063 + 0.578 * u,
        y = mouth(x),
        w = breadth(x) * (1 - 0.106 * u ** 12);
      const radius = 0.0035 + 0.002 * sin(i * 31) ** 2;
      oval(
        x,
        y + 0.046 + 0.008 * cos(i * 1.7),
        s * w * 0.937,
        radius * 0.8,
        radius,
        0.004,
        0x302c1f,
        'head',
        0,
        6,
      );
      const size = 0.055 + 0.043 * sin(PI * u) + 0.012 * sin(i * 1.74);
      const z = s * (0.614 * w - 0.004);
      loft(
        [
          [x, y + 0.033, 0.018, 0.012, z, -90],
          [x + 0.002, y - 0.008, 0.016, 0.011, z, -89],
          [x - 0.005, y - size * 0.51, 0.011, 0.008, z, -101],
          [x - 0.019, y - size, 0.001, 0.001, z, -117],
        ],
        0xd9c69b,
        'head',
        8,
        2,
      );
      if (i > 1)
        loft(
          [
            [x - 0.021, y - 0.026, 0.014, 0.01, z * 0.83, 90],
            [x - 0.021, y + 0.004, 0.011, 0.007, z * 0.83, 95],
            [x - 0.032, y + 0.037, 0.001, 0.001, z * 0.83, 107],
          ],
          0xc7b28b,
          'jaw',
          7,
          2,
        );
    }
  }
}
