import { integument } from './integument';
import { SkinRaster } from '../ui/skinRaster';
import type { sculpt } from './sculpt';
import type { Motion } from './motion';

export type Model = ReturnType<typeof sculpt>;
export type Frame = {
  brightness?: number;
  swim?: number;
  yaw: number;
  elevation?: number;
  center: number[];
  span: number;
  rough: boolean;
  motion: Motion;
};
export type Render = (frame: Frame) => void;

// Transform the same weighted vertices as the GPU studio on devices
// without WebGL. Each point has at most two nonzero bone influences.
let shadedScales: Float32Array | undefined;
export function portrait(
  canvas: HTMLCanvasElement,
  model: Model,
  size = 1,
  frequency = 1.4,
): Render {
  const ctx = canvas.getContext('2d')!;
  const { geometry: g, rig } = model;
  const raster = new SkinRaster((shadedScales ??= integument(512).shading));
  const layer = document.createElement('canvas');
  const p = g.attributes.position.array,
    n = g.attributes.normal.array,
    color = g.attributes.color.array;
  const uv = Float32Array.from(g.attributes.uv.array, (x) => x * 512);
  const index = g.index!.array,
    bones = g.attributes.skinIndex.array,
    weights = g.attributes.skinWeight.array;
  const v = new Float32Array(p.length * 2);
  const m = new Float32Array(16);
  return ({ yaw, elevation = 0.115, center, span, motion, brightness = 1, swim = 0 }) => {
    const w = canvas.width,
      h = canvas.height;
    if (w !== layer.width || h !== layer.height) {
      layer.width = w;
      layer.height = h;
      raster.resize(ctx, w, h);
    }
    const ca = Math.cos(yaw),
      sa = Math.sin(yaw),
      scale = w / span;
    const [cx, cy, cz] = center;
    ctx.clearRect(0, 0, w, h);
    function shade(x: number, y: number, z: number, r: number, opacity: number) {
      ctx.save();
      ctx.translate(
        w / 2 + scale * ((x - cx) * ca - (z - cz) * sa),
        h / 2 + scale * (cy - y + elevation * ((x - cx) * sa + (z - cz) * ca)),
      );
      ctx.scale(scale * r, scale * r * 0.165);
      const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      gradient.addColorStop(0, 'rgba(13,20,17,' + opacity + ')');
      gradient.addColorStop(1, 'rgba(13,20,17,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    shade(0, 0, -0.14 * size, 2.32 * size, 0.32 * (1 - swim));
    for (const point of motion.contacts)
      shade(
        point.x + 0.09 * size,
        0,
        point.z,
        0.54 * size,
        0.62 * (1 - swim) * Math.max(0, 1.1 - (point.y * 2) / size),
      );
    raster.clear((512 * frequency) / scale);
    const matrices = rig.boneMatrices!;
    for (let i = 0, j = 0, k = 0; i < p.length; i += 3, j += 4, k += 6) {
      const a = 16 * bones[j],
        b = 16 * bones[j + 1],
        t = weights[j + 1];
      for (let f = 0; f < 15; f++) m[f] = matrices[a + f] + t * (matrices[b + f] - matrices[a + f]);
      const x = p[i] * m[0] + p[i + 1] * m[4] + p[i + 2] * m[8] + m[12] - cx;
      const y = p[i] * m[1] + p[i + 1] * m[5] + p[i + 2] * m[9] + m[13] - cy;
      const z = p[i] * m[2] + p[i + 1] * m[6] + p[i + 2] * m[10] + m[14] - cz;
      const depth = x * sa + z * ca;
      v[k] = w / 2 + scale * (x * ca - z * sa);
      v[k + 1] = h / 2 - scale * (y - elevation * depth);
      v[k + 2] = depth + elevation * y;
      const nx = n[i] * m[0] + n[i + 1] * m[4] + n[i + 2] * m[8];
      const ny = n[i] * m[1] + n[i + 1] * m[5] + n[i + 2] * m[9];
      const nz = n[i] * m[2] + n[i + 1] * m[6] + n[i + 2] * m[10];
      const front = nx * sa + nz * ca;
      const right = nx * ca - nz * sa;
      const diffuse = Math.max(0, ny * 0.775 + front * 0.47 + right * 0.42);
      const gloss = Math.max(0, ny * 0.45 + front * 0.857 + right * 0.23) ** 14;
      const rim = Math.max(0, ny * 0.64 - front * 0.77) ** 3;
      const light =
        brightness *
        (0.34 + 1.48 * diffuse + rim * 1.1) *
        Math.min(1, 0.83 + (0.35 * (y + cy)) / size);
      for (let l = 0; l < 3; l++)
        v[k + 3 + l] = 255 * Math.sqrt(color[i + l] * light) + rim * 67 + gloss * 12;
    }
    for (let i = 0; i < index.length; i += 3)
      raster.triangle(v, uv, index[i] * 6, index[i + 1] * 6, index[i + 2] * 6);
    raster.shadeCreases(scale * size);
    layer.getContext('2d')!.putImageData(raster.buffer, 0, 0);
    ctx.drawImage(layer, 0, 0);
  };
}
