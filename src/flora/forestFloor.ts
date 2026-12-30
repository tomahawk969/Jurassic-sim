import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type { EraConfig, FloraEnvironmentState, PlantRecord, QualityLevel } from '../data/types';
import type { TerrainSystem } from '../world/terrain';
import { WORLD_HALF_SIZE } from '../world/terrain';
import { computeStageHeightFactor } from './growth';
import { createSpeciesGeometries } from './plantGeometries';
import { getFloraSpecies } from './speciesRegistry';
import { leafMap } from './leafMap';
import { createFoliageWindMaterial } from './windShader';
import type { SkyAtmosphereOutput } from '../world/sky';

const tileSize = 10;
const ranges = { low: 32, medium: 52, high: 74 };
const tau = Math.PI * 2;
type Site = {
  x: number;
  z: number;
  y: number;
  yaw: number;
  size: number;
  hue: number;
  nx: number;
  nz: number;
  kind: 'fern' | 'leaves' | 'wood' | 'shrub';
};

export function fernSuitability(humidity: number, moisture: number, above: number, shade: number) {
  if (above < 0.04 || above > 32) return 0;
  const bank = 1 - THREE.MathUtils.smoothstep(above, 0.3, 4);
  return (
    Math.min(0.98, (0.18 + moisture * 0.54 + shade * 0.28 + bank * 0.48) * humidity * 1.26) *
    (1 - THREE.MathUtils.smoothstep(above, 18, 32))
  );
}

// Both tapered roots and fallen trees run along local +Z. Irregular broken ends
// and a few branch stubs keep the silhouette visible at first-person height.
function woodGeometry(root: boolean) {
  const pos: number[] = [],
    colors: number[] = [],
    indices: number[] = [];
  const rng = new SeededRandom(root ? 'buttress' : 'nurse-log');
  const color = new THREE.Color();
  function limb(
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    r: number,
    tip: number,
    steps: number,
  ) {
    const sides = 9,
      start = pos.length / 3;
    const axis = new THREE.Vector3(dx, dy, dz).normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), axis).normalize();
    const up = new THREE.Vector3().crossVectors(axis, right);
    for (let j = 0; j <= steps; j++) {
      const t = j / steps;
      for (let k = 0; k < sides; k++) {
        const a = (k * tau) / sides;
        const rad = (r + (tip - r) * t) * rng.range(0.87, 1.08);
        const p = new THREE.Vector3(x + t * dx, y + t * dy, z + t * dz);
        if (root) p.y -= Math.sin(t * Math.PI) * 0.38;
        p.addScaledVector(right, Math.cos(a) * rad).addScaledVector(up, Math.sin(a) * rad);
        if (j === steps) p.z += rng.range(-0.021, 0.021);
        const moss = Math.sin(a) > 0.15 && rng.chance(root ? 0.52 : 0.78);
        color.set(moss ? '#617236' : '#64452e').multiplyScalar(rng.range(0.46, 1.15));
        pos.push(...p.toArray());
        colors.push(...color.toArray());
        if (j) {
          const i = start + j * sides + k,
            n = start + j * sides + ((k + 1) % sides);
          indices.push(i - sides, n - sides, i, i, n - sides, n);
        }
      }
    }
    for (const end of [0, steps]) {
      const i = start + end * sides;
      for (let k = 1; k < sides - 1; k++) indices.push(i, i + k, i + k + 1);
    }
  }
  if (root) limb(0, 1, 0, 0.32, -1.25, 1, 1.06, 0.046, 5);
  else {
    limb(0, 0, 0, 0.12, 0.06, 1, 1, 0.68, 7);
    limb(0.1, 0.35, 0.31, 1.6, 1.2, 0.08, 0.38, 0.17, 2);
    limb(0, 0.35, 0.66, -1.35, 1.6, 0.07, 0.36, 0.12, 2);
  }
  return geometry(pos, colors, indices);
}

function geometry(pos: number[], colors: number[], indices: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

// Dry, folded leaflets and small sticks gathered in loose patches.
function litterGeometry() {
  const rng = new SeededRandom('duff');
  const pos: number[] = [],
    colors: number[] = [],
    indices: number[] = [];
  for (let j = 0; j < 14; j++) {
    const x = rng.range(-0.7, 0.7),
      z = rng.range(-0.7, 0.7),
      a = rng.range(0, tau);
    const w = j % 4 === 0 ? 0.009 : rng.range(0.025, 0.065),
      l = j % 4 === 0 ? 0.29 : rng.range(0.065, 0.18);
    const c = new THREE.Color(rng.pick(['#ad773d', '#815031', '#b39855', '#67452b', '#705d28']));
    const i = pos.length / 3;
    for (const [u, v, h] of [
      [-l, 0, 0.01],
      [0, -w, 0.025],
      [0, 0, 0.045],
      [0, w, 0.02],
      [l, 0, 0.012],
    ]) {
      pos.push(x + Math.cos(a) * u - Math.sin(a) * v, h, z + Math.sin(a) * u + Math.cos(a) * v);
      colors.push(...c.toArray());
    }
    indices.push(i, i + 2, i + 1, i + 1, i + 2, i + 4, i, i + 3, i + 2, i + 2, i + 3, i + 4);
  }
  return geometry(pos, colors, indices);
}

export class ForestFloor {
  readonly group = new THREE.Group();
  private readonly leaves = createFoliageWindMaterial({
    kind: 'ground-fern',
    map: leafMap('ground-fern'),
    windAmplitude: 0.072,
  });
  private readonly understory: ReturnType<typeof createFoliageWindMaterial>;
  private readonly bark = new THREE.MeshStandardMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.93,
  });
  private readonly meshes: Record<Site['kind'] | 'root' | 'detail', THREE.InstancedMesh>;
  private readonly tiles = new Map<number, Site[]>();
  private readonly pose = new THREE.Object3D();
  private readonly tint = new THREE.Color();
  private readonly frustum = new THREE.Frustum();
  private readonly view = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  private level: QualityLevel;
  private readonly shade = new Float32Array(50 * 50);
  private nextSurvey = -1;
  private readonly exclusionZones: { x: number; z: number; radius: number; radiusSq: number }[];
  constructor(
    private terrain: TerrainSystem,
    private era: EraConfig,
    level: QualityLevel,
    exclusionZones: ReadonlyArray<{ x: number; z: number; radius: number }> = [],
  ) {
    this.level = level;
    this.exclusionZones = [];
    for (let i = 0; i < exclusionZones.length; i += 1) {
      const zone = exclusionZones[i];
      if (
        zone.radius > 0 &&
        Number.isFinite(zone.x) &&
        Number.isFinite(zone.z) &&
        Number.isFinite(zone.radius)
      ) {
        this.exclusionZones.push({
          x: zone.x,
          z: zone.z,
          radius: zone.radius,
          radiusSq: zone.radius * zone.radius,
        });
      }
    }
    this.bark.onBeforeCompile = (shader) => {
      shader.vertexShader =
        'varying vec3 vWood;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvWood=position;',
        );
      shader.fragmentShader =
        'varying vec3 vWood;\n' +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `
        #include <color_fragment>
        float ridge=vWood.x*61.+vWood.y*43.+sin(vWood.z*59.+vWood.x*12.);
        float grain=sin(ridge)*.13+sin(ridge*2.12+vWood.z*76.)*.08;
        diffuseColor.rgb*=1.+grain*(1.-smoothstep(.45,2.6,fwidth(ridge)));
      `,
        );
    };
    const fern = createSpeciesGeometries(getFloraSpecies('ground-fern')!);
    const kind = era.id === 'cretaceous' ? 'flowering-shrub' : 'cycad';
    const shrub = createSpeciesGeometries(getFloraSpecies(kind)!);
    shrub.far.dispose();
    this.understory = createFoliageWindMaterial({ kind, map: leafMap(kind), windAmplitude: 0.046 });
    this.meshes = {
      detail: new THREE.InstancedMesh(fern.near, this.leaves.material, 420),
      shrub: new THREE.InstancedMesh(shrub.near, this.understory.material, 340),
      fern: new THREE.InstancedMesh(fern.far, this.leaves.material, 8400),
      wood: new THREE.InstancedMesh(woodGeometry(false), this.bark, 340),
      leaves: new THREE.InstancedMesh(litterGeometry(), this.bark, 1450),
      root: new THREE.InstancedMesh(woodGeometry(true), this.bark, 1800),
    };
    for (const [key, m] of Object.entries(this.meshes)) {
      m.count = 0;
      m.name = 'ForestFloor-' + key;
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.receiveShadow = true;
      this.group.add(m);
    }
  }
  applyQuality(level: QualityLevel) {
    this.level = level;
    this.tiles.clear();
    this.nextSurvey = -1;
  }

  private isInsideExclusionZone(x: number, z: number, extraPad = 0): boolean {
    const zones = this.exclusionZones;
    for (let i = 0; i < zones.length; i += 1) {
      const zone = zones[i];
      const dx = x - zone.x;
      const dz = z - zone.z;
      if (extraPad <= 0) {
        if (dx * dx + dz * dz <= zone.radiusSq) return true;
      } else {
        const r = zone.radius + extraPad;
        if (dx * dx + dz * dz <= r * r) return true;
      }
    }
    return false;
  }

  private tile(i: number, j: number) {
    const key = i + 25 + (j + 25) * 50;
    const cached = this.tiles.get(key);
    if (cached) return cached;
    const stream = new SeededRandom(this.terrain.seed + '::floor::' + i + ',' + j);
    const sites: Site[] = [];
    const shade = this.shade[key];
    for (let k = 0; k < 13; k++) {
      const rng = stream.fork(k);
      const x = (i + rng.next()) * tileSize,
        z = (j + rng.next()) * tileSize;
      const s = this.terrain.sampleSurface(x, z);
      const above = s.h - this.terrain.waterLevel;
      if (s.steep || above < 0.05 || above > 32 || this.terrain.isInRiverChannel(x, z, 1.0)) continue;
      const suit = fernSuitability(this.era.atmosphere.humidity, s.moisture, above, shade);
      const patch = k < 8;
      if (patch && !rng.chance(suit)) continue;
      const isWoodSlot = k === 12;
      const n = patch ? rng.int(5, 11) : isWoodSlot ? 1 : rng.int(1, 3);
      const spread = patch ? 1.85 : 1.6;
      for (let l = 0; l < n; l++) {
        const px = x + rng.range(-spread, spread),
          pz = z + rng.range(-spread, spread);
        if (Math.max(Math.abs(px), Math.abs(pz)) >= WORLD_HALF_SIZE - 1) continue;
        if (this.isInsideExclusionZone(px, pz)) continue;
        const { h, steep, nx, nz } = this.terrain.sampleSurface(px, pz);
        if (steep || h < this.terrain.waterLevel + 0.03 || this.terrain.isInRiverChannel(px, pz, 1.2)) continue;
        const kind = patch
          ? k < 5 && l === 0 && rng.chance(0.58)
            ? 'shrub'
            : 'fern'
          : isWoodSlot && rng.chance(0.3 + shade * 0.44)
            ? 'wood'
            : 'leaves';
        const size =
          kind === 'shrub'
            ? rng.range(0.86, 2.05)
            : kind === 'fern'
              ? rng.range(0.26, 0.86) * (0.82 + suit * 0.54)
              : kind === 'wood'
                ? rng.range(1.6, 4.8)
                : rng.range(0.8, 1.55);
        const yaw = rng.range(0, tau);
        if (kind === 'wood') {
          const mx = px + Math.sin(yaw) * size * 0.5;
          const mz = pz + Math.cos(yaw) * size * 0.5;
          const ex = px + Math.sin(yaw) * size;
          const ez = pz + Math.cos(yaw) * size;
          if (this.isInsideExclusionZone(mx, mz) || this.isInsideExclusionZone(ex, ez)) continue;
        }
        sites.push({ x: px, z: pz, y: h, nx, nz, yaw, size, hue: rng.next(), kind });
      }
    }
    this.tiles.set(key, sites);
    return sites;
  }

  update(
    time: number,
    camera: THREE.PerspectiveCamera,
    plants: readonly PlantRecord[],
    env: FloraEnvironmentState,
    sky: SkyAtmosphereOutput,
    sun: THREE.Vector3,
  ) {
    for (const u of [this.leaves.uniforms, this.understory.uniforms]) {
      u.uWindTime.value = time;
      u.uWindStrength.value = env.windStrength;
      u.uWindDir.value.set(env.windDirectionX, env.windDirectionZ);
      u.uSunColor.value.copy(sky.sunColor);
      u.uSunIntensity.value = sky.sunIntensity;
      u.uSunDir.value.copy(sun);
      u.uRainFilm.value = this.terrain.forestLight.film.value;
    }
    this.bark.roughness = 0.93 - 0.42 * this.terrain.forestLight.film.value;
    const { x: cx, z: cz } = camera.position,
      range = ranges[this.level],
      rangeSq = range * range;
    for (const mesh of this.group.children as THREE.InstancedMesh[]) mesh.count = 0;
    const survey = time >= this.nextSurvey;
    if (survey) {
      this.nextSurvey = time + 30;
      this.shade.fill(0);
    }
    this.frustum.setFromProjectionMatrix(
      this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    for (const p of plants) {
      if (!p.active || p.heightScale < 4) continue;
      const h = p.heightScale * computeStageHeightFactor(p);
      if (h < 3) continue;
      if (survey && p.stage !== 'dead') {
        const index = Math.floor(p.x / tileSize) + 25 + (Math.floor(p.z / tileSize) + 25) * 50;
        this.shade[index] = Math.min(1, this.shade[index] + h * 0.036);
      }
      const treeDistSq = (p.x - cx) ** 2 + (p.z - cz) ** 2;
      if (treeDistSq > rangeSq || h < 6) continue;
      this.sphere.center.set(p.x, p.y, p.z);
      this.sphere.radius = 4;
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      const rootFade = 1 - THREE.MathUtils.smoothstep(treeDistSq, 0.64 * rangeSq, rangeSq);
      for (let i = 0; i < 5; i++) {
        const a = p.rotationY + i * 2.44;
        const size = h * (0.077 + 0.025 * Math.sin(7 * a));
        this.placeWood(p.x, p.z, a, size, h * 0.019 * rootFade, true);
      }
    }
    if (survey) this.tiles.clear();
    const ix = Math.floor(cx / tileSize),
      iz = Math.floor(cz / tileSize),
      r = Math.ceil(range / tileSize);
    for (const key of this.tiles.keys()) {
      const x = (key % 50) - 25,
        z = Math.floor(key / 50) - 25;
      if (Math.abs(x - ix) > r || Math.abs(z - iz) > r) this.tiles.delete(key);
    }
    const pose = this.pose;
    for (let i = Math.max(-25, ix - r); i <= Math.min(24, ix + r); i++)
      for (let j = Math.max(-25, iz - r); j <= Math.min(24, iz + r); j++) {
        const x = (i + 0.5) * tileSize,
          z = (j + 0.5) * tileSize;
        if ((x - cx) ** 2 + (z - cz) ** 2 > (range + 8) ** 2) continue;
        this.sphere.center.set(x, this.terrain.sampleSurface(x, z).h, z);
        this.sphere.radius = 13;
        if (!this.frustum.intersectsSphere(this.sphere)) continue;
        for (const site of this.tile(i, j)) {
          const { kind, x, y, z, yaw, size, nx, nz, hue } = site;
          const d2 = (cx - x) ** 2 + (cz - z) ** 2;
          const limit = kind === 'leaves' ? range * 0.68 : range;
          const limitSq = limit * limit;
          if (d2 >= limitSq || y < env.waterLevel + 0.02) continue;
          const fade = 1 - THREE.MathUtils.smoothstep(d2, 0.64 * limitSq, limitSq);
          if (kind === 'wood') {
            this.placeWood(x, z, yaw, size, size * 0.074 * fade, false);
            continue;
          }
          const useDetail =
            kind === 'fern' &&
            d2 < 121 &&
            this.level !== 'low' &&
            this.meshes.detail.count < this.meshes.detail.instanceMatrix.count;
          const m = useDetail ? this.meshes.detail : this.meshes[kind];
          if (m.count >= m.instanceMatrix.count) continue;
          pose.position.set(x, y - (kind === 'leaves' ? 0 : 0.04), z);
          pose.rotation.set(nz, yaw, -nx, 'ZXY');
          pose.scale.setScalar(size * fade);
          pose.updateMatrix();
          m.setMatrixAt(m.count, pose.matrix);
          if (kind === 'fern' || kind === 'shrub') {
            this.tint.setHSL(
              0.19 + hue * 0.071 - env.seasonFoliageDryness * 0.074,
              0.42 + 0.2 * hue,
              0.115 + 0.106 * hue,
            );
            m.setColorAt(m.count, this.tint);
          }
          m.count++;
        }
      }
    for (const mesh of this.group.children as THREE.InstancedMesh[]) {
      mesh.visible = mesh.count > 0;
      if (!mesh.visible) continue;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  private placeWood(x: number, z: number, yaw: number, length: number, radius: number, root: boolean) {
    const m = root ? this.meshes.root : this.meshes.wood;
    if (m.count >= m.instanceMatrix.count || radius < 0.005) return;
    const tx = x + Math.sin(yaw) * length,
      tz = z + Math.cos(yaw) * length;
    if (
      this.exclusionZones.length > 0 &&
      (this.isInsideExclusionZone(x, z) ||
        this.isInsideExclusionZone((x + tx) * 0.5, (z + tz) * 0.5) ||
        this.isInsideExclusionZone(tx, tz))
    ) {
      return;
    }
    const y = this.terrain.sampleSurface(x, z).h,
      dy = this.terrain.sampleSurface(tx, tz).h - y;
    if (Math.abs(dy) > length * 0.47 || (!root && y + dy < this.terrain.getEffectiveWaterLevel()))
      return;
    const pose = this.pose;
    pose.position.set(x, y + radius * (root ? 0.04 : 0.36), z);
    pose.rotation.set(-Math.atan2(dy, length), yaw, 0, 'YXZ');
    pose.scale.set(radius, radius, Math.hypot(dy, length));
    pose.updateMatrix();
    m.setMatrixAt(m.count++, pose.matrix);
  }

  dispose() {
    this.group.removeFromParent();
    for (const mesh of this.group.children as THREE.InstancedMesh[]) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
    this.tiles.clear();
    for (const layer of [this.leaves, this.understory]) {
      layer.depth.dispose();
      layer.material.map?.dispose();
      layer.material.dispose();
    }
    this.bark.dispose();
  }
}
