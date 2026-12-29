import * as THREE from 'three';
import type { FaunaSimulation } from '../fauna/faunaSimulation';
import type { TerrainSystem } from './terrain';

type Trace = { x: number; z: number; time: number; heading: number; size: number; water: boolean };

// Visual history is independent of the AI and never writes to its random stream.
export class AnimalTraces {
  readonly group = new THREE.Group();
  private readonly tracks: Trace[] = [];
  private readonly previous = new Map<
    number,
    { x: number; z: number; time: number; side: number }
  >();
  private readonly stamp = new THREE.Object3D();
  private readonly prints = this.batch(new THREE.CircleGeometry(1, 10), 0x261c11, 0.38);
  private readonly ripples = this.batch(new THREE.RingGeometry(0.93, 1, 36), 0xc6f3ef, 0.43);

  private batch(shape: THREE.BufferGeometry, color: number, opacity: number) {
    shape.rotateX(-Math.PI / 2);
    const material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const mesh = new THREE.InstancedMesh(shape, material, 320);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    this.group.add(mesh);
    return mesh;
  }

  update(time: number, terrain: TerrainSystem, fauna: FaunaSimulation, camera: THREE.Vector3) {
    const level = terrain.getEffectiveWaterLevel();
    const film = terrain.forestLight.film.value;
    const pool = fauna.getPool();
    for (const key of this.previous.keys()) {
      if (!pool.some((a) => a.active && a.mind.serial === key)) this.previous.delete(key);
    }
    for (const a of pool) {
      if (!a.active || a.state === 'die' || (camera.x - a.x) ** 2 + (camera.z - a.z) ** 2 > 80 ** 2)
        continue;
      const species = fauna.speciesList.find((s) => s.id === a.speciesId)!;
      if (species.locomotion === 'flying') continue;
      const prev = this.previous.get(a.mind.serial);
      const drinking = a.state === 'drink' && a.mind.feeding > 0;
      const size = Math.max(0.12, species.bodyRadiusM * a.scale);
      if (
        prev &&
        (drinking
          ? time - prev.time < 0.85
          : Math.hypot(a.x - prev.x, a.z - prev.z) < Math.max(0.42, size * 1.5))
      )
        continue;
      const side = prev ? -prev.side : 1;
      this.previous.set(a.mind.serial, { x: a.x, z: a.z, time, side });
      if (!prev && !drinking) continue;
      let x = a.x + Math.cos(a.heading) * side * size * 0.48;
      let z = a.z - Math.sin(a.heading) * side * size * 0.48;
      if (drinking) {
        const atBank = a.y >= level;
        x = atBank ? a.targetX : a.x;
        z = atBank ? a.targetZ : a.z;
      }
      const site = terrain.sampleSurface(x, z);
      const water = site.h < level;
      if (water) {
        // Only emit surface ripples when the animal actually breaks or skims the waterline;
        // deep-submerged aquatic/diving fauna should not leave phantom surface rings.
        const topY = a.y + species.bodyHeightM * a.scale;
        if (!drinking && (topY < level - 0.35 || a.y > level + 0.25)) continue;
      } else if (drinking || site.steep || (site.h > level + 0.68 && film < 0.32)) {
        continue;
      }
      this.tracks.push({ x, z, time, heading: a.heading, size, water });
      if (this.tracks.length > 320) this.tracks.shift();
    }

    this.prints.count = this.ripples.count = 0;
    const stamp = this.stamp;
    for (let i = this.tracks.length - 1; i >= 0; i--) {
      const p = this.tracks[i];
      const age = (time - p.time) / (p.water ? 2.2 : 42);
      const site = terrain.sampleSurface(p.x, p.z);
      if (age >= 1 || age < 0 || p.water !== site.h < level) {
        this.tracks.splice(i, 1);
        continue;
      }
      if (p.water) {
        const radius = (0.14 + age * 1.7) * Math.min(1.5, 0.65 + p.size * 0.36);
        stamp.position.set(p.x, level + 0.045, p.z);
        stamp.rotation.set(0, 0, 0);
        stamp.scale.set(radius, 1, radius);
      } else {
        const width = p.size * 0.19 * Math.min(1, (1 - age) * 3);
        stamp.position.set(p.x, site.h + 0.022, p.z);
        stamp.rotation.set(Math.asin(site.nz), 0, -Math.asin(site.nx));
        stamp.rotateY(p.heading);
        stamp.scale.set(width, 1, width * 1.6);
      }
      stamp.updateMatrix();
      const mesh = p.water ? this.ripples : this.prints;
      mesh.setMatrixAt(mesh.count++, stamp.matrix);
    }
    this.ripples.instanceMatrix.needsUpdate = true;
    this.prints.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.group.removeFromParent();
    for (const mesh of [this.prints, this.ripples]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
    }
  }
}
