import { makeHide } from '../fauna/hide';
import { Euler, Matrix4 } from 'three';
import type { FaunaRecord, FaunaSpeciesConfig } from '../data/types';
import { createProceduralDinoParts } from '../fauna/proceduralDinos';
import { prepareLegs } from '../fauna/limbMotion';
import { strideMetres, reach, clearance, contactFraction } from '../fauna/gait';
import type { FieldStudy } from '../world/fieldStudy';
import { Habitat } from './habitat';

const segments = ['body', 'neckHead', 'tail', 'limbsA', 'limbsB'] as const;
const width = 900,
  height = 380;
const tau = Math.PI * 2;
let pattern: Uint8Array | undefined;
function hidePixels() {
  if (!pattern) {
    const texture = makeHide();
    pattern = texture.image.data as Uint8Array;
    texture.dispose();
  }
  return pattern;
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
  return { parts, minZ, maxZ, top, bottom, halfWidth, spec };
}

// A small, orthographic software renderer for the actual five-part rigs. No
// WebGL context, readbacks, network loading or separately drawn animal sprites.
export class Specimen {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layer = document.createElement('canvas');
  private readonly buffer: ImageData;
  private readonly scales = hidePixels();
  private readonly depth = new Float32Array(width * height);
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
    this.layer.width = canvas.width = width;
    this.layer.height = canvas.height = height;
    this.ctx = canvas.getContext('2d')!;
    this.buffer = this.ctx.createImageData(width, height);
    canvas.onpointerdown = (e) => {
      this.prevX = e.clientX;
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove = (e) => {
      if (this.prevX === null) return;
      this.turn(((e.clientX - this.prevX) * tau) / Math.max(1, canvas.clientWidth));
      this.prevX = e.clientX;
    };
    canvas.onlostpointercapture = () => (this.prevX = null);
  }

  turn(angle: number) {
    this.yaw = (this.yaw + angle) % tau;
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
    const dt = Math.min(0.12, Math.max(0, (now - this.lastFrame) / 1000));
    if (!change && !this.dirty && (paused || dt < 0.05)) {
      if (paused) this.lastFrame = now;
      return;
    }
    this.lastFrame = now;
    this.dirty = false;
    if (!this.current || this.current.spec.id !== a.speciesId)
      this.current = model(study.fauna.speciesList.find((s) => s.id === a.speciesId)!);
    const { parts, spec, top, bottom, minZ, maxZ, halfWidth } = this.current;
    const flight = spec.locomotion === 'flying',
      biped = spec.locomotion === 'biped';
    if (change) {
      this.world = study;
      this.phase = a.stridePhase;
      this.serial = a.mind.serial;
      this.dip = 0;
      this.yaw = flight ? 1.01 : 0.24;
    }
    const speed = Math.hypot(a.vx, a.vz);
    const running = a.state === 'hunt' || a.state === 'flee';
    const walking = speed > 0.04 && a.state !== 'sleep';
    const stride = strideMetres(a.speciesId, spec.bodyHeightM, biped);
    const duty = contactFraction(biped, running);
    const rest = a.state === 'sleep';
    if (!paused) {
      this.time += dt;
      if (walking) this.phase = (this.phase + dt * Math.min(2.6, speed / stride)) % 1;
      this.dip += ((a.mind.feeding > 0 ? 1 : 0) - this.dip) * Math.min(1, dt * 6);
    }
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
    const horizon = height * (flight && !rest ? 0.49 : 0.855);
    const eyeTilt = flight ? 0.25 : 0.085;
    const focusZ = (minZ + maxZ) / 2;
    const groundOffset = flight && !rest ? (top + bottom) * 0.5 : bottom;
    if (!flight || rest) {
      const shadow = c.createRadialGradient(0, 0, 0, 0, 0, 1);
      shadow.addColorStop(0, 'rgba(12,20,10,.7)');
      shadow.addColorStop(1, 'rgba(9,18,10,0)');
      c.save();
      c.translate(width / 2 - focusZ * scale * cy, horizon - focusZ * scale * sy * eyeTilt + 2);
      c.scale(extent * scale * 0.39, 17);
      c.fillStyle = shadow;
      c.fillRect(-1, -1, 2, 2);
      c.restore();
    }
    this.depth.fill(-Infinity);
    this.buffer.data.fill(0);
    const cycle = this.phase * tau;
    const illumination = this.habitat.brightness;
    for (const part of parts) {
      const { key, pos, pivot, normal, color, morph, legs, vertices: v, indices } = part;
      const fore = key === 'limbsA';
      let pitch = 0,
        yaw = 0,
        roll = 0;
      if (key === 'neckHead') {
        pitch =
          (a.mind.scanning > 0 ? -0.18 : rest ? 0.26 : 0) +
          (walking ? 0.04 * Math.cos(2 * cycle) : 0.022 * Math.sin(t * 2)) +
          this.dip * ((spec.id === 'brachiosaurus' ? 0.95 : 0.62) + 0.04 * Math.sin(t * 7));
        yaw = (a.mind.scanning > 0 ? 0.36 : 0.075) * Math.sin(t * 1.7);
      } else if (key === 'tail') {
        yaw = 0.11 * Math.sin(walking ? cycle - 0.5 : t);
        pitch = 0.025 * Math.cos(t * 2);
      } else if (flight && key !== 'body') {
        roll = (fore ? 1 : -1) * (rest ? 1.1 : 0.46 * Math.sin(t * 6));
      }
      const m = new Matrix4().makeRotationFromEuler(new Euler(pitch, yaw, roll, 'YXZ')).elements;
      const travels = [0, 0],
        lifts = [0, 0];
      if (legs && walking) {
        for (let i = 0; i < (biped ? 1 : 2); i++) {
          const offset = biped
            ? fore
              ? 0.5
              : 0
            : (1 - i) * 0.5 + (fore ? (running ? 0.52 : 0.76) : 0);
          const phase = (this.phase + offset) % 1;
          travels[i] = stride * reach(phase, duty);
          lifts[i] = clearance(phase, duty) * (running ? 1.25 : 1);
        }
      }
      const breath = key === 'body' ? 0.008 * Math.sin(t * 2.3) * spec.bodyHeightM : 0;
      for (let i = 0, j = 0; i < pos.length; i += 3, j += 6) {
        const X = pos[i];
        let Y = pos[i + 1],
          Z = pos[i + 2];
        if (legs && walking && morph) {
          const side = !biped && X > 0 ? 1 : 0;
          Y += morph[side * 2 + 1][i + 1] * lifts[side];
          Z += morph[side * 2][i + 2] * travels[side] + morph[side * 2 + 1][i + 2] * lifts[side];
        }
        const x = pivot[0] + m[0] * X + m[4] * Y + m[8] * Z;
        let y = pivot[1] + m[1] * X + m[5] * Y + m[9] * Z - groundOffset + breath;
        const z = pivot[2] + m[2] * X + m[6] * Y + m[10] * Z - focusZ;
        if (rest && !flight) y -= Math.min(y * 0.73, spec.bodyHeightM * 0.22);
        const depth = z * sy - x * cy;
        v[j] = width / 2 + scale * (cy * z + sy * x);
        v[j + 1] = horizon - scale * (y - eyeTilt * depth);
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
    c.drawImage(this.layer, 0, 0);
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
    if (Math.abs(det) < 0.001) return;
    const left = Math.max(0, Math.ceil(Math.min(x, v[b], v[c])));
    const right = Math.min(width - 1, Math.floor(Math.max(x, v[b], v[c])));
    const first = Math.max(0, Math.ceil(Math.min(y, v[b + 1], v[c + 1])));
    const last = Math.min(height - 1, Math.floor(Math.max(y, v[b + 1], v[c + 1])));
    const rgb = this.buffer.data;
    const ua = uv[a / 3],
      va = uv[a / 3 + 1],
      ub = uv[b / 3],
      vb = uv[b / 3 + 1],
      uc = uv[c / 3],
      vc = uv[c / 3 + 1];
    for (let row = first; row <= last; row++) {
      for (let col = left; col <= right; col++) {
        const f = ((col - x) * s - (row - y) * r) / det;
        const g = ((row - y) * u - (col - x) * w) / det;
        const h = 1 - f - g;
        if (f < 0 || g < 0 || h < 0) continue;
        const p = row * width + col;
        const depth = h * v[a + 2] + f * v[b + 2] + g * v[c + 2];
        if (depth <= this.depth[p]) continue;
        this.depth[p] = depth;
        const tx = Math.floor(h * ua + f * ub + g * uc) & 511;
        const ty = Math.floor(h * va + f * vb + g * vc) & 511;
        const index = 4 * (ty * 512 + tx);
        const grain =
          0.68 +
          this.scales[index] * 0.00062 +
          this.scales[index + 1] * 0.00078 +
          this.scales[index + 2] * 0.00082;
        for (let k = 3; k < 6; k++)
          rgb[p * 4 + k - 3] = (h * v[a + k] + f * v[b + k] + g * v[c + k]) * grain;
        rgb[p * 4 + 3] = 255;
      }
    }
  }
}
