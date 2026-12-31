import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type { FloraArchetype } from '../data/types';

// Each bent spray is built along the U axis. Its alpha silhouette is shared
// by the surface and shadow passes. The strip below it is reserved for wood.
export function leafMap(kind: FloraArchetype) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const rng = new SeededRandom('leaf-' + kind);
  function stem(x: number, y: number, a: number, b: number, w: number, shade: string) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(a, b);
    ctx.lineWidth = w;
    ctx.strokeStyle = shade;
    ctx.stroke();
  }
  function blade(x: number, y: number, a: number, b: number, width: number, shade: number, fan = false) {
    const len = Math.hypot(a - x, b - y);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(b - y, a - x));
    const color = (s: number) => `rgb(${s * 1.02},${s * 1.06},${s * 0.88})`;
    const fill = ctx.createLinearGradient(0, -width, 0, width);
    fill.addColorStop(0, color(shade * 0.7));
    fill.addColorStop(0.49, color(shade));
    fill.addColorStop(0.51, color(shade * 0.81));
    fill.addColorStop(1, color(shade * 1.13));
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    if (fan) {
      ctx.quadraticCurveTo(0.54 * len, -width * 0.19, 0.78 * len, -width);
      ctx.quadraticCurveTo(1.1 * len, -width * 0.54, 0.82 * len, 0);
      ctx.quadraticCurveTo(1.14 * len, 0.55 * width, 0.78 * len, width);
      ctx.quadraticCurveTo(0.47 * len, width * 0.2, 0, 0);
    } else {
      ctx.bezierCurveTo(len * 0.26, -width, len * 0.68, -width, len, 0);
      ctx.bezierCurveTo(len * 0.57, width, len * 0.37, width, 0, 0);
    }
    ctx.fill();
    if (width > 5) {
      stem(0, 0, len * 0.92, 0, 1.1, '#fffbd58c');
      for (let j = 1; j <= 5; j++)
        for (const sign of [-1, 1]) {
          const t = j / 7;
          if (fan) stem(0, 0, len * 0.85, t * width * sign, 0.72, '#ffffcc65');
          else
            stem(
              len * t,
              0,
              len * (t + 0.19),
              Math.sin((t + 0.13) * Math.PI) * width * 0.64 * sign,
              0.7,
              '#ffffdd52',
            );
        }
    }
    ctx.restore();
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 1, 512, 219);
  ctx.clip();
  ctx.translate(0, 110);
  const wide = ['magnolia', 'ginkgo', 'flowering-shrub'].includes(kind);
  const pine = kind === 'early-conifer' || kind === 'araucaria';
  const fern = kind === 'tree-fern' || kind === 'ground-fern';
  const reed = kind === 'horsetail';
  const williamsonia = kind === 'williamsonia';
  const wollemia = kind === 'wollemia';
  const metasequoia = kind === 'metasequoia';
  const tempskya = kind === 'tempskya';

  ctx.lineCap = 'round';
  if (williamsonia) {
    // Spiky, rigid pinnate cycad-like Bennettitalean frond with narrow acute leaflets.
    stem(0, 0, 488, 0, 7.5, '#a88e5e');
    stem(0, -1, 504, -1, 2, '#e8df9e');
    const pairs = 27;
    for (let i = 0; i < pairs; i++) {
      for (const sign of [-1, 1]) {
        const t = (i + rng.range(0.18, 0.82)) / pairs;
        const x = 24 + t * 432;
        const span =
          sign *
          92 *
          (0.28 + 0.72 * Math.sin(Math.PI * Math.pow(t, 0.68))) *
          rng.range(0.88, 1.06);
        const z = Math.min(504, x + 36 + rng.range(-5, 6));
        blade(x, 0, z, span, 6.2, rng.range(174, 254));
      }
    }
    blade(444, 0, 511, 0, 6.8, 232);
  } else if (wollemia) {
    // Lush multi-ranked Wollemi pine shoot with dense, plush strap-like dark-emerald needles.
    stem(0, 0, 486, 0, 8.5, '#8a7356');
    stem(0, -1, 500, -1, 1.8, '#d4c890');
    const pairs = 13;
    for (let i = 0; i < pairs; i++) {
      for (const sign of [-1, 1]) {
        const t = (i + rng.range(0.15, 0.85)) / pairs;
        const x = 28 + t * 418;
        const span =
          sign *
          98 *
          (0.32 + 0.68 * Math.sin(Math.PI * Math.pow(t, 0.74))) *
          rng.range(0.88, 1.06);
        const z = Math.min(502, x + 68 + rng.range(-6, 7));
        stem(x, 0, z, span, 3.6, '#b8b27c');
        const count = 11;
        for (let j = 0; j < count; j++) {
          const u = j / count;
          const ax = x + (z - x) * u;
          const ay = span * u;
          const side = j % 2 === 0 ? 1 : -1;
          const scale = (1 - u * 0.36) * rng.range(0.82, 1.12);
          blade(
            ax,
            ay,
            ax + 18 * scale + side * 20 * scale,
            ay + sign * 22 * scale - side * sign * 7,
            scale * 9.6,
            rng.range(160, 248),
          );
        }
      }
    }
    blade(434, 0, 511, 0, 15, 224);
  } else if (metasequoia) {
    // Airy, strictly opposite, delicate feathery dawn-redwood conifer filigree.
    stem(0, 0, 492, 0, 5.5, '#c4986c');
    stem(0, -1, 506, -1, 1.5, '#f0e2aa');
    const pairs = 15;
    for (let i = 0; i < pairs; i++) {
      const t = (i + 0.45) / pairs;
      const x = 26 + t * 428;
      const env = 0.24 + 0.76 * Math.sin(Math.PI * Math.pow(t, 0.76));
      for (const sign of [-1, 1]) {
        const span = sign * 96 * env * rng.range(0.92, 1.05);
        const z = Math.min(502, x + 56 + rng.range(-4, 5));
        stem(x, 0, z, span, 2.0, '#d8cf96');
        const count = 11;
        for (let j = 0; j < count; j++) {
          const u = (j + 0.3) / count;
          const ax = x + (z - x) * u;
          const ay = span * u;
          const scale = (1 - u * 0.48) * rng.range(0.84, 1.1);
          for (const side of [-1, 1]) {
            blade(
              ax,
              ay,
              ax + 11 * scale + side * 12 * scale,
              ay + sign * 12 * scale - side * sign * 5.5,
              scale * 4.8,
              rng.range(182, 255),
            );
          }
        }
      }
    }
    blade(446, 0, 511, 0, 11, 236);
  } else if (tempskya) {
    // Compact, deeply dissected bipinnate shaggy fern frond for false-trunk column.
    stem(0, 0, 488, 0, 5.2, '#9e9262');
    stem(0, -1, 504, -1, 1.6, '#e6e0a2');
    const pairs = 19;
    for (let i = 0; i < pairs; i++) {
      for (const sign of [-1, 1]) {
        const t = (i + rng.range(0.15, 0.85)) / pairs;
        const x = 22 + t * 434;
        const span =
          sign *
          94 *
          (0.3 + 0.7 * Math.sin(Math.PI * Math.pow(t, 0.65))) *
          rng.range(0.86, 1.07);
        const z = Math.min(502, x + 44 + rng.range(-6, 7));
        stem(x, 0, z, span, 2.2, '#cbc88c');
        const count = 8;
        for (let j = 0; j < count; j++) {
          const u = j / count;
          const ax = x + (z - x) * u;
          const ay = span * u;
          const side = j % 2 === 0 ? 1 : -1;
          const scale = (1 - u * 0.45) * rng.range(0.78, 1.15);
          blade(
            ax,
            ay,
            ax + 9 * scale + side * 14 * scale,
            ay + sign * 13 * scale - side * sign * 7.5,
            scale * 5.6,
            rng.range(168, 252),
          );
        }
      }
    }
    blade(440, 0, 511, 0, 8.5, 228);
  } else {
    const pairs = wide ? 7 : pine ? 14 : fern ? 17 : reed ? 1 : 24;
    stem(0, 0, 485, 0, reed ? 58 : wide || pine ? 9 : 6, '#b59b6c');
    stem(0, -1, 505, -1, 2, '#eee8ac');
    for (let i = 0; i < pairs; i++)
      for (const sign of [-1, 1]) {
        const t = (i + rng.range(0.12, 0.88)) / pairs;
        const x = 30 + t * (wide ? 397 : 421);
        const span =
          sign *
          (wide ? 63 : 96) *
          (0.26 + 0.74 * Math.sin(Math.PI * Math.pow(t, 0.72))) *
          rng.range(0.84, 1.07);
        const z = Math.min(
          500,
          x + (wide ? 42 : pine ? 64 : kind === 'cycad' ? 24 : 48) + rng.range(-7, 8),
        );
        if (wide || pine || fern) {
          stem(x, 0, z, span, pine ? 4 : 2.6, '#d4cf91');
          const count = wide ? 4 : pine ? 10 : 9;
          for (let j = 0; j < count; j++) {
            const u = j / count;
            const ax = x + (z - x) * u,
              ay = span * u;
            const side = j % 2 === 0 ? 1 : -1;
            const scale = (1 - u * 0.46) * rng.range(0.76, 1.17);
            if (wide) {
              const end = ax + scale * (side > 0 ? 61 : 19);
              blade(
                ax,
                ay,
                end,
                ay + sign * scale * (side > 0 ? -8 : 49),
                scale * 31,
                rng.range(170, 248),
                kind === 'ginkgo',
              );
            } else {
              blade(
                ax,
                ay,
                ax + (pine ? 20 : 10) * scale + side * (pine ? 24 : 15) * scale,
                ay + sign * (pine ? 23 : 14) * scale - side * sign * 8,
                scale * (pine ? 10 : 6.4),
                rng.range(165, 252),
              );
            }
          }
        } else if (!reed) {
          blade(x, 0, z, span, kind === 'palm' ? 12 : 8, rng.range(164, 254));
        }
      }
    blade(
      wide ? 400 : 437,
      0,
      511,
      0,
      wide ? 34 : pine ? 16 : reed ? 37 : 7,
      226,
      kind === 'ginkgo',
    );
  }
  ctx.restore();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 224, 512, 32);
  // Dilate color into transparent texels to avoid black edges under minification.
  const pixels = ctx.getImageData(0, 0, 512, 256);
  for (let i = 0; i < pixels.data.length; i += 4)
    if (!pixels.data[i + 3]) {
      pixels.data[i] = 190;
      pixels.data[i + 1] = 199;
      pixels.data[i + 2] = 174;
    }

  const map = new THREE.DataTexture(new Uint8Array(pixels.data.buffer), 512, 256);
  map.flipY = true;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  map.anisotropy = 4;
  return map;
}
