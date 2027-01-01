import { hasDetail, immersion, waterAnimal } from '../v6/freshwater';
import { dinosaur } from '../v6/species';
import { anatomy as profiles } from '../v6/profiles';
import { strideCycles } from '../fauna/steering';
import { Motion } from '../v6/motion';
import { activity, poseSpecies } from '../v6/locomotion';
import { portrait } from '../v6/portrait';
import { SkinRaster } from './skinRaster';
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

// Use the forest skin and skeleton for dinosaurs, including on software-only devices.
export function detailed(spec: FaunaSpeciesConfig, canvas: HTMLCanvasElement) {
  const mesh = dinosaur(spec);
  mesh.geometry.computeBoundingBox();
  const box = mesh.geometry.boundingBox!;
  const size =
    (profiles[spec.id]?.hip[1] ?? (waterAnimal(spec) ? spec.bodyHeightM * 0.79 : 2.08)) / 2.08;
  const draw = portrait(canvas, mesh, size, Math.max(0.71, 1.4 / size));
  return {
    mesh,
    draw,
    motion: new Motion(),
    center: (box.min.x + box.max.x) * 0.5,
    length: box.max.x - box.min.x,
    height: box.max.y,
    spec,
  };
}

// A small, orthographic software renderer for the selected animal. No
// WebGL context, readbacks, network loading or separately drawn animal sprites.
export class Specimen {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layer = document.createElement('canvas');
  private readonly raster = new SkinRaster();
  private factor = 1;
  private readonly gait = new GaitBlend();
  private speed = 0;
  private sleep = 0;
  private scan = 0;
  private targetYaw = 0.24;
  private readonly habitat = new Habitat(width, height);
  private current?: ReturnType<typeof model> | ReturnType<typeof detailed>;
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
    if (this.raster.buffer?.width !== units * 45) {
      const w = (this.canvas.width = this.layer.width = units * 45);
      const h = (this.canvas.height = this.layer.height = units * 19);
      this.factor = w / width;
      this.ctx.setTransform(this.factor, 0, 0, this.factor, 0, 0);
      this.raster.resize(this.ctx, w, h);
      this.dirty = true;
    }
    if (!change && paused && !this.dirty) return;
    this.yaw = damp(this.yaw, this.targetYaw, dt, this.prevX === null ? 18 : 38);
    this.dirty = Math.abs(this.yaw - this.targetYaw) > 0.0002;
    if (!this.dirty) this.yaw = this.targetYaw = this.targetYaw % tau;
    if (!this.current || this.current.spec.id !== a.speciesId) {
      const species = study.fauna.speciesList.find((s) => s.id === a.speciesId)!;
      this.current = hasDetail(species) ? detailed(species, this.layer) : model(species);
    }
    const { spec } = this.current;
    const flight = spec.locomotion === 'flying',
      biped = spec.locomotion === 'biped' || spec.id === 'spinosaurus';
    if (change) {
      this.world = study;
      this.phase = a.stridePhase;
      this.serial = a.mind.serial;
      this.yaw = this.targetYaw = flight ? 1.01 : 0.24;
    }
    const resting = a.state === 'sleep' && Math.hypot(a.vx, a.vz) < 0.03;
    const speed = resting ? 0 : Math.hypot(a.vx, a.vz);
    const running = a.state === 'hunt' || a.state === 'flee';
    const stride = strideMetres(a.speciesId, spec.bodyHeightM, biped);
    const elapsed = paused ? 0 : dt;
    this.time += elapsed;
    this.speed = change ? speed : damp(this.speed, speed, elapsed, 10);
    this.gait.update(speed, spec.walkSpeedMps, running, elapsed, change);
    const depth = study.terrain.getEffectiveWaterLevel() - a.y;
    const swim = immersion(spec, depth);
    const cadence = strideCycles(this.speed / Math.max(0.01, stride * a.scale), a.turnRate, biped, swim);
    this.phase = (this.phase + elapsed * Math.min(2.6, cadence)) % 1;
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
    if ('mesh' in this.current) {
      const detail = this.current;
      const action = activity(a, spec);
      if (change) detail.motion = new Motion(action);
      detail.motion.step(elapsed, action, spec, a, swim);
      detail.motion.stride = this.phase;
      poseSpecies(spec, detail.mesh, detail.motion, a, swim);
      const stretch = 1 + 0.28 * (detail.motion.weights.drink + detail.motion.weights.feed);
      const span = flight
        ? 7.12
        : Math.max(
            detail.length * (0.52 + 0.63 * Math.abs(Math.cos(this.yaw))) * stretch,
            ((detail.height + 0.11 * detail.length * Math.abs(Math.sin(this.yaw))) * width) /
              (height * 0.74),
          );
      const waterY = height * 0.85 - (Math.min(depth, detail.height * 1.18) * width) / span;
      if (swim > 0) {
        c.save();
        c.globalAlpha = swim;
        const lake = c.createLinearGradient(0, waterY, 0, height);
        lake.addColorStop(0, '#6a9991');
        lake.addColorStop(1, '#173f41');
        c.fillStyle = lake;
        c.fillRect(0, waterY, width, height - waterY);
        c.restore();
      }
      detail.draw({
        swim: flight ? 1 : swim,
        motion: detail.motion,
        center: [detail.center, flight ? 0 : (span * 0.35 * height) / width, 0],
        yaw: this.yaw,
        span,
        rough: false,
        brightness: this.habitat.brightness,
      });
      c.drawImage(this.layer, 0, 0, width, height);
      if (swim > 0) {
        c.save();
        c.globalAlpha = swim;
        c.fillStyle = 'rgba(28,90,92,.34)';
        c.fillRect(0, waterY, width, height - waterY);
        c.fillStyle = 'rgba(224,247,220,.43)';
        for (let i = 0; i < 70; i++)
          c.fillRect(
            (i * 113 + t * 9) % width,
            waterY + Math.sin(i + t * 1.6) * 1.5 + (i % 7) ** 2,
            7 + (i % 21),
            1.2,
          );
        c.restore();
      }
      this.habitat.foreground(c, study, t);
      return;
    }
    const { parts, top, bottom, minZ, maxZ, halfWidth } = this.current;
    const sy = Math.sin(this.yaw),
      cy = Math.cos(this.yaw);
    const extent = Math.abs(cy) * (maxZ - minZ) + Math.abs(sy) * halfWidth * 2;
    const scale = Math.min(
      (width * 0.81) / Math.max(extent, (maxZ - minZ) * 0.52),
      (height * (flight ? 0.45 : 0.74)) / Math.max(0.1, top - bottom),
    );
    const texels = this.current.skinFrequency / (scale * this.factor);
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
    this.raster.clear(texels);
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
        this.raster.triangle(v, part.uv, 6 * indices[i], 6 * indices[i + 1], 6 * indices[i + 2]);
    }
    this.layer.getContext('2d')!.putImageData(this.raster.buffer, 0, 0);
    c.drawImage(this.layer, 0, 0, width, height);
    this.habitat.foreground(c, study, t);
  }
}
