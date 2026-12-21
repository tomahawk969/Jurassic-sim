import { makeHide } from '../fauna/hide';
import { Euler, Matrix4 } from 'three';
import type { FaunaRecord, FaunaSpeciesConfig } from '../data/types';
import { createProceduralDinoParts } from '../fauna/proceduralDinos';
import { prepareLegs } from '../fauna/limbMotion';
import { strideMetres, reach, damp, GaitBlend } from '../fauna/gait';
import type { FieldStudy } from '../world/fieldStudy';
import { Habitat } from './habitat';

const segments = ['body', 'neckHead', 'tail', 'limbsA', 'limbsB'] as const;
const width = 900,
  height = 380;
const tau = Math.PI * 2;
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

function model(spec: FaunaSpeciesConfig) {
  const rig = createProceduralDinoParts(spec);
  let minZ = Infinity,
    maxZ = -Infinity,
    top = 0,
    bottom = Infinity,
    halfWidth = 0;
  const skinFrequency = 512 / Math.max(0.07, spec.bodyLengthM * 0.2);
  const parts = segments.map((key) => {
    const mesh = rig[key];
    const pivot = key === 'body' ? [0, 0, 0] : rig.pivots[key];
    const legs = (key === 'limbsA' || key === 'limbsB') && spec.locomotion !== 'flying';
    if (legs) prepareLegs(mesh, pivot[1], spec.locomotion === 'quadruped', key === 'limbsA');
    const pos = mesh.getAttribute('position').array;
    const normal = mesh.getAttribute('normal').array;
    const color = mesh.getAttribute('color').array;
    for (let i = 0; i < pos.length; i += 3) {
      halfWidth = Math.max(halfWidth, Math.abs(pos[i] + pivot[0]));
      top = Math.max(top, pos[i + 1] + pivot[1]);
      bottom = Math.min(bottom, pos[i + 1] + pivot[1]);
      minZ = Math.min(minZ, pos[i + 2] + pivot[2]);
      maxZ = Math.max(maxZ, pos[i + 2] + pivot[2]);
    }
    // Bind scutes to rest coordinates, so they turn and flex with each segment.
    const uv = new Float32Array((pos.length / 3) * 2);
    for (let i = 0, j = 0; i < pos.length; i += 3, j += 2) {
      uv[j] = skinFrequency * (pos[i + 2] + pivot[2] + pos[i] * 0.58);
      uv[j + 1] = skinFrequency * (pos[i + 1] + pivot[1] + pos[i] * 0.37);
    }
    return {
      key,
      pos,
      normal,
      color,
      pivot,
      legs,
      uv,
      indices: mesh.index!.array,
      morph: mesh.morphAttributes.position?.map((a) => a.array),
      vertices: new Float32Array(pos.length * 2),
    };
  });
  return {
    parts,
    hip: rig.pivots.limbsB[1],
    skinFrequency,
    minZ,
    maxZ,
    top,
    bottom,
    halfWidth,
    spec,
  };
}

// A small, orthographic software renderer for the actual five-part rigs. No
// WebGL context, readbacks, network loading or separately drawn animal sprites.
export class Specimen {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layer = document.createElement('canvas');
  private buffer!: ImageData;
  private factor = 1;
  private mip = 0;
  private readonly gait = new GaitBlend();
  private speed = 0;
  private sleep = 0;
  private scan = 0;
  private targetYaw = 0.24;
  private readonly scales = hidePixels();
  private depth!: Float32Array;
  private readonly habitat = new Habitat(width, height);
  private current?: ReturnType<typeof model>;
  private time = 0;
  private phase = 0;
  private dip = 0;
  private yaw = 0.24;
  private prevX: number | null = null;
  private serial = -1;
  private world?: FieldStudy;
  private lastFrame = -1;
  private dirty = true;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    canvas.onpointerdown = (e) => {
      this.prevX = e.clientX;
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove = (e) => {
      if (this.prevX === null) return;
      this.turn(((e.clientX - this.prevX) * tau) / Math.max(1, canvas.clientWidth));
      this.prevX = e.clientX;
    };
    canvas.onpointercancel = canvas.onlostpointercapture = () => (this.prevX = null);
  }

  turn(angle: number) {
    this.targetYaw += angle;
    this.dirty = true;
  }

  draw(study: FieldStudy, a: FaunaRecord | undefined, now: number, paused: boolean) {
    if (!a) {
      if (this.current) this.ctx.clearRect(0, 0, width, height);
      this.current = undefined;
      return;
    }
    const change =
      this.world !== study ||
      this.serial !== a.mind.serial ||
      this.current?.spec.id !== a.speciesId;
    const dt = change ? 0 : Math.min(0.06, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;

    // Keep a 45:19 drawing surface. Render above CSS resolution for smoother
    // edges on standard displays and use the native density on retina screens.
    const density = Math.max(1.75, window.devicePixelRatio);
    const units = Math.min(36, Math.max(16, Math.ceil((this.canvas.clientWidth * density) / 45)));
    if (this.buffer?.width !== units * 45) {
      const w = (this.canvas.width = this.layer.width = units * 45);
      const h = (this.canvas.height = this.layer.height = units * 19);
      this.factor = w / width;
      this.ctx.setTransform(this.factor, 0, 0, this.factor, 0, 0);
      this.buffer = this.ctx.createImageData(w, h);
      this.depth = new Float32Array(w * h);
      this.dirty = true;
    }
    if (!change && paused && !this.dirty) return;
    this.yaw = damp(this.yaw, this.targetYaw, dt, this.prevX === null ? 18 : 38);
    this.dirty = Math.abs(this.yaw - this.targetYaw) > 0.0002;
    if (!this.dirty) this.yaw = this.targetYaw = this.targetYaw % tau;
    if (!this.current || this.current.spec.id !== a.speciesId)
      this.current = model(study.fauna.speciesList.find((s) => s.id === a.speciesId)!);
    const { parts, spec, top, bottom, minZ, maxZ, halfWidth } = this.current;
    const flight = spec.locomotion === 'flying',
      biped = spec.locomotion === 'biped';
    if (change) {
      this.world = study;
      this.phase = a.stridePhase;
      this.serial = a.mind.serial;
      this.yaw = this.targetYaw = flight ? 1.01 : 0.24;
    }
    const resting = a.state === 'sleep';
    const speed = resting ? 0 : Math.hypot(a.vx, a.vz);
    const running = a.state === 'hunt' || a.state === 'flee';
    const stride = strideMetres(a.speciesId, spec.bodyHeightM, biped);
    const elapsed = paused ? 0 : dt;
    this.time += elapsed;
    this.speed = change ? speed : damp(this.speed, speed, elapsed, 10);
    this.gait.update(speed, spec.walkSpeedMps, running, elapsed, change);
    this.phase = (this.phase + elapsed * Math.min(2.6, this.speed / stride)) % 1;
    const feeding = Number(a.mind.feeding > 0),
      scanning = Number(a.mind.scanning > 0);
    this.dip = change ? feeding : damp(this.dip, feeding, elapsed, 5);
    this.scan = change ? scanning : damp(this.scan, scanning, elapsed, 7);
    this.sleep = change ? Number(resting) : damp(this.sleep, Number(resting), elapsed, 4);
    const duty = this.gait.duty(biped);
    const walk = flight ? 0 : this.gait.weight;
    const c = this.ctx,
      t = this.time;
    this.habitat.paint(c, study, t);
    const sy = Math.sin(this.yaw),
      cy = Math.cos(this.yaw);
    const extent = Math.abs(cy) * (maxZ - minZ) + Math.abs(sy) * halfWidth * 2;
    const scale = Math.min(
      (width * 0.81) / Math.max(extent, (maxZ - minZ) * 0.52),
      (height * (flight ? 0.45 : 0.74)) / Math.max(0.1, top - bottom),
    );
    const texels = this.current.skinFrequency / (scale * this.factor);
    this.mip = Math.min(this.scales.length - 1, Math.max(0, Math.floor(Math.log2(texels))));
    const airborne = flight ? 1 - this.sleep : 0;
    const horizon = height * (0.855 - airborne * 0.365);
    const eyeTilt = flight ? 0.25 : 0.085;
    const focusZ = (minZ + maxZ) / 2;
    const groundOffset = bottom + airborne * (top - bottom) * 0.5;
    if (airborne < 1) {
      const shadow = c.createRadialGradient(0, 0, 0, 0, 0, 1);
      shadow.addColorStop(0, 'rgba(12,20,10,.7)');
      shadow.addColorStop(1, 'rgba(9,18,10,0)');
      c.save();
      c.globalAlpha = 1 - airborne;
      c.translate(
        width / 2 - focusZ * scale * cy,
        height * 0.855 - focusZ * scale * sy * eyeTilt + 2,
      );
      c.scale(extent * scale * 0.39, 17);
      c.fillStyle = shadow;
      c.fillRect(-1, -1, 2, 2);
      c.restore();
    }
    this.depth.fill(-Infinity);
    this.buffer.data.fill(0);
    const cycle = this.phase * tau;
    // Move the ribcage toward the supporting leg. Blend the translation
    // down the upper leg, keeping feet fixed throughout the stance.
    const hip = this.current.hip;
    const sway = walk * hip * (biped ? 0.032 : 0.018) * Math.sin(cycle);
    const rise = walk * hip * (0.014 + 0.005 * this.gait.run) * (1 - Math.cos(2 * cycle));
    const illumination = this.habitat.brightness;
    for (const part of parts) {
      const { key, pos, pivot, normal, color, morph, legs, vertices: v, indices } = part;
      const fore = key === 'limbsA';
      let pitch = 0,
        yaw = 0,
        roll = 0;
      if (key === 'neckHead') {
        pitch =
          this.sleep * 0.26 -
          this.scan * 0.18 +
          (walk * 0.04 * Math.cos(2 * cycle + 0.36) + (1 - walk) * 0.022 * Math.sin(t * 2)) +
          this.dip * ((spec.id === 'brachiosaurus' ? 0.95 : 0.62) + 0.04 * Math.sin(t * 7));
        yaw = (0.075 + this.scan * 0.285) * Math.sin(t * 1.7);
      } else if (key === 'tail') {
        yaw = 0.11 * (walk * Math.sin(cycle - 0.5) + (1 - walk) * Math.sin(t));
        pitch = 0.025 * Math.cos(t * 2);
      } else if (flight && key !== 'body') {
        roll = (fore ? 1 : -1) * (this.sleep * 1.1 + airborne * 0.46 * Math.sin(t * 6));
      }
      const m = new Matrix4().makeRotationFromEuler(new Euler(pitch, yaw, roll, 'YXZ')).elements;
      const travels = [0, 0],
        lifts = [0, 0];
      if (legs && walk > 0.0001) {
        for (let i = 0; i < (biped ? 1 : 2); i++) {
          const phase = this.gait.phase(this.phase, biped, fore, i);
          travels[i] = stride * walk * reach(phase, duty);
          lifts[i] = this.gait.lift(phase, duty);
        }
      }
      const breath = key === 'body' ? 0.008 * Math.sin(t * 2.3) * spec.bodyHeightM : 0;
      for (let i = 0, j = 0; i < pos.length; i += 3, j += 6) {
        const X = pos[i];
        let Y = pos[i + 1],
          Z = pos[i + 2];
        if (legs && walk > 0.0001 && morph) {
          const side = !biped && X > 0 ? 1 : 0;
          Y += morph[side * 2 + 1][i + 1] * lifts[side];
          Z += morph[side * 2][i + 2] * travels[side] + morph[side * 2 + 1][i + 2] * lifts[side];
        }
        const support = legs ? Math.min(1, Math.max(0, 1 + (1.5 * pos[i + 1]) / pivot[1])) : 1;
        const x = sway * support + pivot[0] + m[0] * X + m[4] * Y + m[8] * Z;
        let y = pivot[1] + m[1] * X + m[5] * Y + m[9] * Z - groundOffset + breath + rise * support;
        const z = pivot[2] + m[2] * X + m[6] * Y + m[10] * Z - focusZ;
        if (!flight) y -= this.sleep * Math.min(y * 0.73, spec.bodyHeightM * 0.22);
        const depth = z * sy - x * cy;
        v[j] = this.factor * (width / 2 + scale * (cy * z + sy * x));
        v[j + 1] = this.factor * (horizon - scale * (y - eyeTilt * depth));
        v[j + 2] = depth + eyeTilt * y;
        const nx = m[0] * normal[i] + m[4] * normal[i + 1] + m[8] * normal[i + 2];
        const ny = m[1] * normal[i] + m[5] * normal[i + 1] + m[9] * normal[i + 2];
        const nz = m[2] * normal[i] + m[6] * normal[i + 1] + m[10] * normal[i + 2];
        const right = nz * cy + nx * sy,
          front = nz * sy - nx * cy;
        const diffuse = Math.max(0, 0.78 * ny + 0.51 * front - 0.36 * right);
        const rim = Math.pow(Math.max(0, 0.65 * ny - 0.76 * front), 3) * 0.7;
        const light = illumination * (0.38 + 1.36 * diffuse + rim);
        for (let k = 0; k < 3; k++)
          v[j + 3 + k] = 255 * Math.sqrt(Math.max(0, color[i + k] * light)) + rim * 65;
      }
      for (let i = 0; i < indices.length; i += 3)
        this.triangle(v, part.uv, 6 * indices[i], 6 * indices[i + 1], 6 * indices[i + 2]);
    }
    this.layer.getContext('2d')!.putImageData(this.buffer, 0, 0);
    c.drawImage(this.layer, 0, 0, width, height);
    this.habitat.foreground(c, study, t);
  }

  private triangle(v: Float32Array, uv: Float32Array, a: number, b: number, c: number) {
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
