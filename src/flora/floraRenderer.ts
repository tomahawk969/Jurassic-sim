import { leafMap } from './leafMap';
import * as THREE from 'three';
import type {
  EraConfig,
  FloraEnvironmentState,
  FloraSpeciesConfig,
  PlantRecord,
  QualityPresetConfig,
} from '../data/types';
import type { FloraSimulation } from './floraSimulation';
import { createSpeciesGeometries } from './plantGeometries';
import { getFloraSpeciesForEra } from './speciesRegistry';
import { createFoliageWindMaterial, type WindUniforms } from './windShader';

interface LodThresholds {
  near: number;
  far: number;
}

const MAX_PICK_DISTANCE_SQ = 180 * 180;

const LAYER_LOD_DISTANCES: Record<
  FloraSpeciesConfig['canopyLayer'],
  LodThresholds
> = {
  canopy: { near: 75, far: 320 },
  understory: { near: 55, far: 210 },
  ground: { near: 36, far: 105 },
};

const WIND_AMPLITUDE_BY_ARCHETYPE: Record<
  FloraSpeciesConfig['archetype'],
  number
> = {
  araucaria: 0.028,
  ginkgo: 0.036,
  'tree-fern': 0.065,
  cycad: 0.045,
  'ground-fern': 0.11,
  'early-conifer': 0.032,
  horsetail: 0.095,
  magnolia: 0.042,
  palm: 0.072,
  'flowering-shrub': 0.058,
};

interface SpeciesRenderBucket {
  species: FloraSpeciesConfig;
  nearGeometry: THREE.BufferGeometry;
  farGeometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  uniforms: WindUniforms;
  nearMesh: THREE.InstancedMesh;
  farMesh: THREE.InstancedMesh;
  nearCount: number;
  farCount: number;
  nearDistSq: number;
  farDistSq: number;
  castsNearShadow: boolean;
  colorYoung: THREE.Color;
  colorMature: THREE.Color;
  colorOld: THREE.Color;
  colorDead: THREE.Color;
}

/**
 * Computes a continuous height multiplier [0.08..1.05] from plant life stage,
 * growthProgress, and decayProgress without sudden pops across transitions.
 */
function computeStageHeightFactor(plant: PlantRecord): number {
  const g = plant.growthProgress;
  let baseFactor: number;

  if (g < 0.15) {
    // Seed sprout: 0.08 -> 0.14
    baseFactor = 0.08 + (g / 0.15) * 0.06;
  } else if (g < 0.45) {
    // Sapling: 0.14 -> 0.62
    baseFactor = 0.14 + ((g - 0.15) / 0.3) * 0.48;
  } else if (g < 0.88) {
    // Mature: 0.62 -> 1.00
    baseFactor = 0.62 + ((g - 0.45) / 0.43) * 0.38;
  } else {
    // Old: 1.00 -> 1.05
    baseFactor = 1.0 + ((g - 0.88) / 0.12) * 0.05;
  }

  if (plant.stage === 'dead') {
    return baseFactor * Math.max(0.55, 1 - plant.decayProgress * 0.35);
  }
  return baseFactor;
}

/**
 * Renders the simulated flora ecosystem with up to 10 InstancedMesh draw calls
 * (1 near + 1 far LOD per species), per-instance frustum culling, GPU wind
 * sway, and stage/health-driven foliage tinting.
 */
export class FloraRenderer {
  readonly group = new THREE.Group();

  private readonly simulation: FloraSimulation;
  private readonly buckets: SpeciesRenderBucket[] = [];
  private readonly bucketBySpeciesId = new Map<string, SpeciesRenderBucket>();
  private readonly capacity: number;

  // Pre-allocated scratch objects for zero-allocation per-frame updates.
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly tempSphere = new THREE.Sphere();
  private readonly tempPos = new THREE.Vector3();
  private readonly tempQuat = new THREE.Quaternion();
  private readonly tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tempScale = new THREE.Vector3();
  private readonly tempMatrix = new THREE.Matrix4();
  private readonly tempColor = new THREE.Color();
  private readonly dryFoliageTint = new THREE.Color('#9a8b48');
  private readonly pickRaycaster = new THREE.Raycaster();
  private readonly pickNdc = new THREE.Vector2();
  private readonly pickSphere = new THREE.Sphere();
  private readonly pickHitPoint = new THREE.Vector3();

  private readonly selectionRingGeometry: THREE.RingGeometry;
  private readonly selectionRingMaterial: THREE.MeshBasicMaterial;
  private readonly selectionRing: THREE.Mesh;

  private quality: QualityPresetConfig;
  private visibleInstanceCount = 0;
  private disposed = false;

  constructor(
    simulation: FloraSimulation,
    era: EraConfig,
    quality: QualityPresetConfig,
  ) {
    this.simulation = simulation;
    this.quality = quality;
    this.capacity = Math.max(1, simulation.getPoolCapacity());
    this.group.name = 'flora-renderer';

    const speciesList = getFloraSpeciesForEra(era);
    const initColor = new THREE.Color(1, 1, 1);

    for (let i = 0; i < speciesList.length; i += 1) {
      const species = speciesList[i];
      const lodGeos = createSpeciesGeometries(species);
      const { material, depth, uniforms } = createFoliageWindMaterial({
        map: leafMap(species.archetype),
        kind: species.archetype,
        side: THREE.DoubleSide,
        roughness: species.canopyLayer === 'canopy' ? 0.86 : 0.82,
        metalness: 0.0,
        windAmplitude: WIND_AMPLITUDE_BY_ARCHETYPE[species.archetype],
      });

      const nearMesh = new THREE.InstancedMesh(
        lodGeos.near,
        material,
        this.capacity,
      );
      nearMesh.customDepthMaterial = depth;
      nearMesh.name = `flora-${species.id}-near`;
      nearMesh.frustumCulled = false;
      nearMesh.receiveShadow = true;
      nearMesh.count = 0;
      nearMesh.visible = false;
      nearMesh.setColorAt(0, initColor);
      nearMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (nearMesh.instanceColor !== null) {
        nearMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      }

      const farMesh = new THREE.InstancedMesh(
        lodGeos.far,
        material,
        this.capacity,
      );
      farMesh.name = `flora-${species.id}-far`;
      farMesh.frustumCulled = false;
      farMesh.castShadow = false;
      farMesh.receiveShadow = true;
      farMesh.count = 0;
      farMesh.visible = false;
      farMesh.setColorAt(0, initColor);
      farMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (farMesh.instanceColor !== null) {
        farMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      }

      this.group.add(nearMesh);
      this.group.add(farMesh);

      const castsNearShadow =
        species.canopyLayer === 'canopy' ||
        species.archetype === 'tree-fern' ||
        species.archetype === 'palm';

      const bucket: SpeciesRenderBucket = {
        species,
        nearGeometry: lodGeos.near,
        farGeometry: lodGeos.far,
        material,
        uniforms,
        nearMesh,
        farMesh,
        nearCount: 0,
        farCount: 0,
        nearDistSq: 1,
        farDistSq: 1,
        castsNearShadow,
        colorYoung: new THREE.Color(species.colors.foliageYoung),
        colorMature: new THREE.Color(species.colors.foliageMature),
        colorOld: new THREE.Color(species.colors.foliageOld),
        colorDead: new THREE.Color(species.colors.dead),
      };

      this.buckets.push(bucket);
      this.bucketBySpeciesId.set(species.id, bucket);
    }

    this.selectionRingGeometry = new THREE.RingGeometry(0.74, 1.0, 32);
    this.selectionRingGeometry.rotateX(-Math.PI / 2);
    this.selectionRingMaterial = new THREE.MeshBasicMaterial({
      color: 0x6ee7b7,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.selectionRing = new THREE.Mesh(
      this.selectionRingGeometry,
      this.selectionRingMaterial,
    );
    this.selectionRing.name = 'flora-selection-ring';
    this.selectionRing.visible = false;
    this.selectionRing.renderOrder = 2;
    this.group.add(this.selectionRing);

    this.applyQualitySettingsOnly(quality);
  }

  /**
   * Updates LOD distances, shadow casting, and simulation density for a new
   * quality preset.
   */
  applyQuality(quality: QualityPresetConfig): void {
    if (this.disposed) {
      return;
    }
    this.simulation.applyQuality(quality);
    this.applyQualitySettingsOnly(quality);
  }

  /**
   * Performs per-instance frustum culling, distance LOD selection, transform
   * composition, wind uniform updates, and optional selection ring placement
   * for the current frame.
   */
  update(
    simTimeSeconds: number,
    camera: THREE.PerspectiveCamera,
    env: FloraEnvironmentState,
    selectedPlantId?: number | null,
    atmosphere?: {
      sunDirection: THREE.Vector3;
      sunColor: THREE.Color;
      sunIntensity: number;
    },
  ): void {
    if (this.disposed) {
      return;
    }

    const bucketCount = this.buckets.length;
    for (let i = 0; i < bucketCount; i += 1) {
      const bucket = this.buckets[i];
      bucket.nearCount = 0;
      bucket.farCount = 0;
      bucket.uniforms.uWindTime.value = simTimeSeconds;
      bucket.uniforms.uWindStrength.value = env.windStrength;
      bucket.uniforms.uWindDir.value.set(
        env.windDirectionX,
        env.windDirectionZ,
      );
      if (atmosphere !== undefined) {
        bucket.uniforms.uSunDir.value.copy(atmosphere.sunDirection);
        bucket.uniforms.uSunColor.value.copy(atmosphere.sunColor);
        bucket.uniforms.uSunIntensity.value = atmosphere.sunIntensity;
      }
    }

    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const camX = camera.position.x;
    const camY = camera.position.y;
    const camZ = camera.position.z;

    const pool = this.simulation.getPool();
    const poolLen = pool.length;
    const seasonDryness = THREE.MathUtils.clamp(
      env.seasonFoliageDryness,
      0,
      1,
    );

    let cachedSpeciesId = '';
    let cachedBucket: SpeciesRenderBucket | undefined;

    for (let i = 0; i < poolLen; i += 1) {
      const plant = pool[i];
      if (!plant.active) {
        continue;
      }

      let bucket: SpeciesRenderBucket | undefined;
      if (plant.speciesId === cachedSpeciesId) {
        bucket = cachedBucket;
      } else {
        bucket = this.bucketBySpeciesId.get(plant.speciesId);
        cachedSpeciesId = plant.speciesId;
        cachedBucket = bucket;
      }

      if (bucket === undefined) {
        continue;
      }

      const heightFactor = computeStageHeightFactor(plant);
      const worldHeight = plant.heightScale * heightFactor;

      const dx = plant.x - camX;
      const dy = plant.y + worldHeight * 0.45 - camY;
      const dz = plant.z - camZ;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq > bucket.farDistSq) {
        continue;
      }

      // Generous bounding sphere prevents screen-edge pop-in and keeps nearby shadow casters.
      this.tempSphere.center.set(
        plant.x,
        plant.y + worldHeight * 0.48,
        plant.z,
      );
      this.tempSphere.radius = Math.max(1.4, worldHeight * 0.78);
      if (!this.frustum.intersectsSphere(this.tempSphere)) {
        continue;
      }

      const isNear = distSq <= bucket.nearDistSq;
      const targetMesh = isNear ? bucket.nearMesh : bucket.farMesh;
      const writeIdx = isNear ? bucket.nearCount : bucket.farCount;

      if (writeIdx >= this.capacity) {
        continue;
      }

      // Slightly sink trunk base on slopes to prevent uphill/downhill edge gaps.
      const baseSink = Math.min(0.14, bucket.species.trunkRadiusM * 0.18);
      this.tempPos.set(plant.x, plant.y - baseSink, plant.z);

      let leanX = plant.leanX;
      let leanZ = plant.leanZ;
      if (plant.stage === 'dead') {
        const slump = plant.decayProgress * 0.24;
        leanX += leanX >= 0 ? slump : -slump;
        leanZ += leanZ >= 0 ? slump * 0.6 : -slump * 0.6;
      }

      this.tempEuler.set(leanX, plant.rotationY, leanZ, 'YXZ');
      this.tempQuat.setFromEuler(this.tempEuler);

      let widthFactor = worldHeight;
      if (plant.stage === 'sapling') {
        widthFactor *= 0.92;
      } else if (plant.stage === 'dead') {
        widthFactor *= Math.max(0.55, 1 - plant.decayProgress * 0.28);
      }

      this.tempScale.set(widthFactor, worldHeight, widthFactor);
      this.tempMatrix.compose(this.tempPos, this.tempQuat, this.tempScale);
      targetMesh.setMatrixAt(writeIdx, this.tempMatrix);

      this.computePlantFoliageColor(plant, bucket, seasonDryness, this.tempColor);
      targetMesh.setColorAt(writeIdx, this.tempColor);

      if (isNear) {
        bucket.nearCount += 1;
      } else {
        bucket.farCount += 1;
      }
    }

    let totalVisible = 0;
    for (let i = 0; i < bucketCount; i += 1) {
      const bucket = this.buckets[i];
      bucket.nearMesh.count = bucket.nearCount;
      bucket.nearMesh.visible = bucket.nearCount > 0;
      if (bucket.nearCount > 0) {
        bucket.nearMesh.instanceMatrix.needsUpdate = true;
        if (bucket.nearMesh.instanceColor !== null) {
          bucket.nearMesh.instanceColor.needsUpdate = true;
        }
      }

      bucket.farMesh.count = bucket.farCount;
      bucket.farMesh.visible = bucket.farCount > 0;
      if (bucket.farCount > 0) {
        bucket.farMesh.instanceMatrix.needsUpdate = true;
        if (bucket.farMesh.instanceColor !== null) {
          bucket.farMesh.instanceColor.needsUpdate = true;
        }
      }

      totalVisible += bucket.nearCount + bucket.farCount;
    }

    this.visibleInstanceCount = totalVisible;
    this.updateSelectionRing(selectedPlantId ?? null, simTimeSeconds);
  }

  /**
   * Raycasts active plants from normalized device coordinates using height and
   * canopy bounding spheres with zero per-call allocations. Returns the pool ID
   * of the closest hit plant within picking range, or null if none match.
   */
  pickPlantAtNdc(
    ndcX: number,
    ndcY: number,
    camera: THREE.PerspectiveCamera,
  ): number | null {
    if (this.disposed) {
      return null;
    }

    camera.updateMatrixWorld();
    this.pickNdc.set(ndcX, ndcY);
    this.pickRaycaster.setFromCamera(this.pickNdc, camera);

    const ray = this.pickRaycaster.ray;
    const camPos = camera.position;
    const camX = camPos.x;
    const camY = camPos.y;
    const camZ = camPos.z;

    const pool = this.simulation.getPool();
    const poolLen = pool.length;

    let cachedSpeciesId = '';
    let cachedBucket: SpeciesRenderBucket | undefined;
    let bestPlantId: number | null = null;
    let bestDistSq = Infinity;

    for (let i = 0; i < poolLen; i += 1) {
      const plant = pool[i];
      if (!plant.active) {
        continue;
      }

      let bucket: SpeciesRenderBucket | undefined;
      if (plant.speciesId === cachedSpeciesId) {
        bucket = cachedBucket;
      } else {
        bucket = this.bucketBySpeciesId.get(plant.speciesId);
        cachedSpeciesId = plant.speciesId;
        cachedBucket = bucket;
      }

      if (bucket === undefined) {
        continue;
      }

      const heightFactor = computeStageHeightFactor(plant);
      const worldHeight = plant.heightScale * heightFactor;

      const dx = plant.x - camX;
      const dy = plant.y + worldHeight * 0.48 - camY;
      const dz = plant.z - camZ;
      const centerDistSq = dx * dx + dy * dy + dz * dz;
      const maxRangeSq = Math.min(bucket.farDistSq, MAX_PICK_DISTANCE_SQ);
      if (centerDistSq > maxRangeSq) {
        continue;
      }

      let radius: number;
      if (bucket.species.canopyLayer === 'canopy') {
        radius = Math.max(0.9, worldHeight * 0.48);
      } else if (bucket.species.canopyLayer === 'understory') {
        radius = Math.max(0.75, worldHeight * 0.5);
      } else {
        radius = Math.max(0.55, worldHeight * 0.65);
      }

      this.pickSphere.center.set(
        plant.x,
        plant.y + worldHeight * 0.5,
        plant.z,
      );
      this.pickSphere.radius = radius;

      if (ray.intersectSphere(this.pickSphere, this.pickHitPoint) === null) {
        continue;
      }

      const hitDistSq = camPos.distanceToSquared(this.pickHitPoint);
      if (hitDistSq < bestDistSq) {
        bestDistSq = hitDistSq;
        bestPlantId = plant.id;
      }
    }

    return bestPlantId;
  }

  /**
   * Returns the total number of plant instances rendered in the most recent frame.
   */
  getVisibleInstanceCount(): number {
    return this.visibleInstanceCount;
  }

  /**
   * Releases all GPU geometries, materials, and instanced buffers.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    for (let i = 0; i < this.buckets.length; i += 1) {
      const bucket = this.buckets[i];
      this.group.remove(bucket.nearMesh);
      this.group.remove(bucket.farMesh);
      bucket.nearMesh.dispose();
      bucket.farMesh.dispose();
      bucket.nearGeometry.dispose();
      bucket.farGeometry.dispose();
      bucket.nearMesh.customDepthMaterial?.dispose();
      bucket.material.map?.dispose();
      bucket.material.dispose();
    }

    this.group.remove(this.selectionRing);
    this.selectionRingGeometry.dispose();
    this.selectionRingMaterial.dispose();

    this.buckets.length = 0;
    this.bucketBySpeciesId.clear();
    this.visibleInstanceCount = 0;
  }

  private updateSelectionRing(
    selectedPlantId: number | null,
    simTimeSeconds: number,
  ): void {
    if (selectedPlantId === null) {
      this.selectionRing.visible = false;
      return;
    }

    const plant = this.simulation.getPlantById(selectedPlantId);
    if (plant === undefined) {
      this.selectionRing.visible = false;
      return;
    }

    const bucket = this.bucketBySpeciesId.get(plant.speciesId);
    const heightFactor = computeStageHeightFactor(plant);
    const worldHeight = plant.heightScale * heightFactor;
    const trunkBaseRadius =
      bucket !== undefined ? bucket.species.trunkRadiusM * 2.8 : 0.9;
    const baseRadius = THREE.MathUtils.clamp(
      Math.max(trunkBaseRadius, worldHeight * 0.24),
      0.75,
      4.2,
    );
    const pulse = 1 + Math.sin(simTimeSeconds * 3.2) * 0.05;
    const radius = baseRadius * pulse;

    this.selectionRing.position.set(plant.x, plant.y + 0.08, plant.z);
    this.selectionRing.scale.set(radius, 1, radius);
    this.selectionRingMaterial.opacity =
      0.62 + Math.sin(simTimeSeconds * 3.2) * 0.14;
    this.selectionRing.visible = true;
  }

  private applyQualitySettingsOnly(quality: QualityPresetConfig): void {
    this.quality = quality;
    const lodMult = this.quality.lodDistanceMultiplier;

    for (let i = 0; i < this.buckets.length; i += 1) {
      const bucket = this.buckets[i];
      const base = LAYER_LOD_DISTANCES[bucket.species.canopyLayer];
      const nearDist = base.near * lodMult;
      const farDist = base.far * lodMult;
      bucket.nearDistSq = nearDist * nearDist;
      bucket.farDistSq = farDist * farDist;
      bucket.nearMesh.castShadow =
        quality.shadowsEnabled && bucket.castsNearShadow;
      bucket.farMesh.castShadow = false;
    }
  }

  private computePlantFoliageColor(
    plant: PlantRecord,
    bucket: SpeciesRenderBucket,
    seasonDryness: number,
    out: THREE.Color,
  ): void {
    const g = plant.growthProgress;

    if (plant.stage === 'dead') {
      const decayMix = Math.min(1, plant.decayProgress * 2.5);
      out.copy(bucket.colorOld).lerp(bucket.colorDead, decayMix);
      const darken = 1 - plant.decayProgress * 0.2;
      out.multiplyScalar(darken);
    } else if (plant.stage === 'seed') {
      out.copy(bucket.colorYoung);
    } else if (plant.stage === 'sapling') {
      const t = Math.max(0, Math.min(1, (g - 0.15) / 0.3));
      out.copy(bucket.colorYoung).lerp(bucket.colorMature, t);
    } else if (plant.stage === 'mature') {
      const t = Math.max(0, Math.min(1, (g - 0.68) / 0.24));
      out.copy(bucket.colorMature).lerp(bucket.colorOld, t * 0.45);
    } else {
      // 'old': blend mature -> full old palette (e.g. golden Ginkgo).
      const t = Math.max(0, Math.min(1, (g - 0.88) / 0.12));
      out.copy(bucket.colorMature).lerp(bucket.colorOld, 0.55 + t * 0.45);
    }

    if (plant.stage !== 'dead') {
      if (plant.health < 0.99) {
        const stress = (1 - Math.max(0, plant.health)) * 0.72;
        out.lerp(bucket.colorDead, stress);
      }

      // Subtle seasonal foliage shift: warm dry olive-ochre during Dry season,
      // slightly richer saturation during Wet season (bark preserved via aFoliageMask).
      if (seasonDryness > 0.25) {
        const dryT = Math.min(1, (seasonDryness - 0.25) / 0.75);
        const drySmooth = dryT * dryT * (3 - 2 * dryT);
        out.lerp(this.dryFoliageTint, drySmooth * 0.28);
      } else if (seasonDryness < 0.25) {
        const wetT = 1 - seasonDryness / 0.25;
        out.offsetHSL(0, wetT * 0.08, -wetT * 0.015);
      }
    }

    if (plant.hueShift !== 0) {
      out.offsetHSL(plant.hueShift, 0, plant.hueShift * 0.35);
    }
  }
}
