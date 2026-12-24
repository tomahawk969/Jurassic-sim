import { makeHide } from '../fauna/hide';
// Cache shaded scales and their half-size levels once. Filtering in the
// rest frame keeps the smallest scutes from sparkling during a step.
const levels: Float32Array[] = [];
function hidePixels() {
  if (levels.length) return levels;
  const texture = makeHide();
  const data = texture.image.data as Uint8Array;
  const full = new Float32Array(512 * 512);
  for (let i = 0; i < full.length; i++) {
    const j = i * 4;
    const nextX = (i + 1) % 512,
      nextY = (Math.floor(i / 512) + 1) % 512;
    const relief = data[j] - data[4 * (nextY * 512 + nextX)];
    full[i] =
      0.61 + data[j] * 0.00086 + data[j + 1] * 0.00097 + data[j + 2] * 0.00087 + relief * 0.00052;
  }
  texture.dispose();
  return mipChain(full, levels);
}

function mipChain(full: Float32Array, levels: Float32Array[] = []) {
  levels.push(full);
  for (let n = 256; n >= 32; n /= 2) {
    const prev = levels[levels.length - 1];
    const level = new Float32Array(n * n);
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const i = 4 * y * n + 2 * x;
        level[y * n + x] = (prev[i] + prev[i + 1] + prev[i + 2 * n] + prev[i + 2 * n + 1]) * 0.25;
      }
    levels.push(level);
  }
  return levels;
}

export class SkinRaster {
  buffer!: ImageData;
  private readonly scales: Float32Array[];
  constructor(shading?: Float32Array) {
    this.scales = shading ? mipChain(shading) : hidePixels();
  }
  private depth!: Float32Array;
  private mip = 0;

  resize(context: CanvasRenderingContext2D, width: number, height: number) {
    this.buffer = context.createImageData(width, height);
    this.depth = new Float32Array(width * height);
  }

  clear(texels: number) {
    this.mip = Math.min(this.scales.length - 1, Math.max(0, Math.floor(Math.log2(texels))));
    this.depth.fill(-Infinity);
    this.buffer.data.fill(0);
  }

  // Approximate contact darkening where a neighbouring surface rises
  // toward the viewer. Use pairs of
  // opposite depth samples, ignoring silhouettes and distant occluders.
  shadeCreases(pixelsPerMetre: number) {
    const { width, height, data } = this.buffer,
      depth = this.depth;
    const radius = Math.max(2, Math.round(0.016 * pixelsPerMetre));
    const offset = radius * width;
    const inv = pixelsPerMetre / radius;
    const horizon = (delta: number) =>
      delta > 0 && delta < 0.36 ? Math.min(1, delta * inv) * (1 - delta / 0.36) : 0;
    for (let y = radius; y < height - radius; y++) {
      const end = (y + 1) * width - radius;
      for (let i = y * width + radius; i < end; i++) {
        const z = depth[i];
        if (z === -Infinity) continue;
        const dx = horizon(depth[i + radius] - z) + horizon(depth[i - radius] - z);
        const dy = horizon(depth[i + offset] - z) + horizon(depth[i - offset] - z);
        const shade = 1 - 0.21 * Math.max(0, dx + dy - 0.72);
        if (shade < 1) {
          data[4 * i] *= shade;
          data[4 * i + 1] *= shade;
          data[4 * i + 2] *= shade;
        }
      }
    }
  }

  triangle(v: Float32Array, uv: Float32Array, a: number, b: number, c: number) {
    const x = v[a],
      y = v[a + 1],
      u = v[b] - x,
      w = v[b + 1] - y,
      r = v[c] - x,
      s = v[c + 1] - y;
    const det = u * s - w * r;
    // The model uses outward CCW winding and paired faces for sheets.
    // Screen Y points down, so the visible faces have negative area.
    if (det >= -0.001) return;
    // Sort by Y for scanline bounds. The barycentric weights below still
    // refer to the original triangle, including at flat tops and bottoms.
    let top = a,
      middle = b,
      bottom = c;
    if (v[top + 1] > v[middle + 1]) {
      const tmp = top;
      top = middle;
      middle = tmp;
    }
    if (v[middle + 1] > v[bottom + 1]) {
      const tmp = bottom;
      bottom = middle;
      middle = tmp;
    }
    if (v[top + 1] > v[middle + 1]) {
      const tmp = top;
      top = middle;
      middle = tmp;
    }
    const { width, height, data: rgb } = this.buffer;
    const inv = 1 / det;
    const level = this.scales[this.mip],
      size = 512 >> this.mip,
      mask = size - 1;
    const mul = size / 512;
    const y0 = v[top + 1],
      y1 = v[middle + 1],
      y2 = v[bottom + 1];
    const first = Math.max(0, Math.ceil(y0));
    const last = Math.min(height - 1, Math.ceil(y2) - 1);
    if (first > last) return;
    const long = (v[bottom] - v[top]) / (y2 - y0);
    const upper = y1 === y0 ? 0 : (v[middle] - v[top]) / (y1 - y0);
    const lower = y2 === y1 ? 0 : (v[bottom] - v[middle]) / (y2 - y1);
    const ua = uv[a / 3],
      va = uv[a / 3 + 1],
      ub = uv[b / 3],
      vb = uv[b / 3 + 1],
      uc = uv[c / 3],
      vc = uv[c / 3 + 1];
    for (let row = first; row <= last; row++) {
      const from = v[top] + (row - y0) * long;
      const to = row < y1 ? v[top] + (row - y0) * upper : v[middle] + (row - y1) * lower;
      const left = Math.max(0, Math.ceil(Math.min(from, to)));
      const right = Math.min(width - 1, Math.ceil(Math.max(from, to)) - 1);
      for (let col = left; col <= right; col++) {
        const f = ((col - x) * s - (row - y) * r) * inv;
        const g = ((row - y) * u - (col - x) * w) * inv;
        const h = 1 - f - g;
        const p = row * width + col;
        const depth = h * v[a + 2] + f * v[b + 2] + g * v[c + 2];
        if (depth <= this.depth[p]) continue;
        this.depth[p] = depth;
        const tx = (h * ua + f * ub + g * uc) * mul;
        const ty = (h * va + f * vb + g * vc) * mul;
        const ix = Math.floor(tx),
          iy = Math.floor(ty);
        const fx = tx - ix,
          fy = ty - iy;
        const x0 = ix & mask,
          x1 = (ix + 1) & mask;
        const row0 = (iy & mask) * size,
          row1 = ((iy + 1) & mask) * size;
        const grain =
          (level[row0 + x0] * (1 - fx) + level[row0 + x1] * fx) * (1 - fy) +
          (level[row1 + x0] * (1 - fx) + level[row1 + x1] * fx) * fy;
        for (let k = 3; k < 6; k++)
          rgb[p * 4 + k - 3] = (h * v[a + k] + f * v[b + k] + g * v[c + k]) * grain;
        rgb[p * 4 + 3] = 255;
      }
    }
  }
}
