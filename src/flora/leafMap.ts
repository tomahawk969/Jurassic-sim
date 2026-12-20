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
  const pairs = wide ? 7 : pine ? 14 : fern ? 17 : reed ? 1 : 24;
  ctx.lineCap = 'round';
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
  blade(wide ? 400 : 437, 0, 511, 0, wide ? 34 : pine ? 16 : reed ? 37 : 7, 226, kind === 'ginkgo');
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
