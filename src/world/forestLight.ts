import * as THREE from 'three';
import type { FaunaRecord, PlantRecord } from '../data/types';
import { getFaunaSpecies } from '../fauna/faunaRegistry';
import { computeStageHeightFactor } from '../flora/growth';

// Local occlusion follows moving bodies even on devices without shadow maps.
// Snap the window to whole texels so stationary trees don't shimmer during flight.
const resolution = 256,
  span = 128,
  density = resolution / span;

export function rainFilm(previous: number, rain: number, sun: number, dt: number) {
  const rate = rain > previous ? 0.36 : 0.012 + 0.032 * sun;
  return THREE.MathUtils.lerp(previous, rain, 1 - Math.exp(-rate * Math.max(0, dt)));
}

export class ForestLight {
  private readonly bytes = new Uint8Array(resolution * resolution);
  readonly contact = new THREE.DataTexture(this.bytes, resolution, resolution, THREE.RedFormat);
  readonly window = { value: new THREE.Vector3(0, 0, 1 / span) };
  readonly film = { value: 0 };
  private lastUpdate = -Infinity;
  private lastTime = 0;

  constructor() {
    this.contact.magFilter = this.contact.minFilter = THREE.LinearFilter;
    this.contact.needsUpdate = true;
  }

  update(
    time: number,
    camera: THREE.Vector3,
    rain: number,
    sun: number,
    plants: readonly PlantRecord[],
    animals: readonly FaunaRecord[],
  ) {
    this.film.value = rainFilm(this.film.value, rain, sun, time - this.lastTime);
    this.lastTime = time;
    const origin = this.window.value;
    if (
      time - this.lastUpdate < 1 / 24 &&
      Math.abs(camera.x - origin.x) < 4 &&
      Math.abs(camera.z - origin.y) < 4
    )
      return;
    this.lastUpdate = time;
    origin.set(
      Math.round(camera.x * density) / density,
      Math.round(camera.z * density) / density,
      1 / span,
    );
    this.bytes.fill(0);
    for (const p of plants) {
      if (
        !p.active ||
        Math.abs(p.x - origin.x) > span / 2 + 8 ||
        Math.abs(p.z - origin.y) > span / 2 + 8
      )
        continue;
      const h = p.heightScale * computeStageHeightFactor(p);
      if (h < 0.4) continue;
      this.stamp(p.x, p.z, h * 0.18 + 0.56, 0.25);
      if (h > 2) this.stamp(p.x, p.z, h * 0.073 + 0.3, 0.57);
    }
    for (const a of animals) {
      if (!a.active) continue;
      const species = getFaunaSpecies(a.speciesId);
      if (!species || species.locomotion === 'flying') continue;
      const size = species.bodyRadiusM * a.scale,
        length = species.bodyLengthM * a.scale;
      const reach = length * 0.12;
      for (let i = -1; i <= 1; i++) {
        this.stamp(
          a.x + i * Math.sin(a.heading) * reach,
          a.z + i * Math.cos(a.heading) * reach,
          Math.max(0.55, size * 1.45),
          0.56 - Math.abs(i) * 0.14,
        );
      }
    }
    this.contact.needsUpdate = true;
  }

  private stamp(x: number, z: number, radius: number, opacity: number) {
    const cx = (x - this.window.value.x) * density + resolution / 2 - 0.5;
    const cz = (z - this.window.value.y) * density + resolution / 2 - 0.5;
    const r = radius * density;
    for (let j = Math.max(0, Math.ceil(cz - r)); j <= Math.min(resolution - 1, cz + r); j++) {
      for (let i = Math.max(0, Math.ceil(cx - r)); i <= Math.min(resolution - 1, cx + r); i++) {
        const f = Math.max(0, 1 - ((cx - i) ** 2 + (cz - j) ** 2) / (r * r));
        const k = i + j * resolution;
        this.bytes[k] = Math.max(this.bytes[k], 255 * opacity * f * f);
      }
    }
  }
}
