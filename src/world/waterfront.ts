import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  EraConfig,
  QualityLevel,
  QualityPresetConfig,
  WeatherState,
} from '../data/types';
import type { SkyAtmosphereOutput } from './sky';
import { TerrainSystem, WORLD_HALF_SIZE } from './terrain';

interface ReedPlacement {
  x: number;
  y: number;
  z: number;
  scaleX: number;
  scaleY: number;
  rotY: number;
  leanX: number;
  leanZ: number;
  hueJitter: number;
}

interface PadPlacement {
  x: number;
  z: number;
  radius: number;
  rotY: number;
  phase: number;
  hasBlossom: boolean;
  shade: number;
}

interface PebblePlacement {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rotY: number;
  tiltX: number;
  tiltZ: number;
  tone: number;
}

interface FishSchool {
  centerX: number;
  centerZ: number;
  radiusX: number;
  radiusZ: number;
  speed: number;
  phase: number;
  depthOffset: number;
  clockwise: number;
}

interface FishRecord {
  schoolIndex: number;
  offsetAngle: number;
  offsetRadius: number;
  offsetY: number;
  scale: number;
  wobblePhase: number;
}

interface DragonflyRecord {
  anchorX: number;
  anchorZ: number;
  orbitRx: number;
  orbitRz: number;
  hoverHeight: number;
  speed: number;
  phase: number;
  dartFreq: number;
  scale: number;
}

const REED_BUDGET: Record<QualityLevel, number> = {
  low: 300,
  medium: 660,
  high: 1120,
};

const PAD_BUDGET: Record<QualityLevel, number> = {
  low: 75,
  medium: 155,
  high: 260,
};

const PEBBLE_BUDGET: Record<QualityLevel, number> = {
  low: 110,
  medium: 250,
  high: 440,
};

const FISH_BUDGET: Record<QualityLevel, number> = {
  low: 18,
  medium: 36,
  high: 60,
};

const DRAGONFLY_BUDGET: Record<QualityLevel, number> = {
  low: 12,
  medium: 26,
  high: 42,
};

/**
 * Living waterfront ecosystem along the lake coves and valley riverbanks:
 * - Wind-swaying shoreline reeds & horsetails
 * - Floating aquatic lily pads (plus paleobotanically accurate Cretaceous water blossoms)
 * - Smooth water-worn underwater pebbles visible through clear shallow water
 * - Instanced schooling fish swimming beneath shallow lake bays (GPU tail wiggle)
 * - Iridescent lakeside dragonflies darting over reeds in calm daytime weather
 */
export class LivingWaterfront {
  readonly group = new THREE.Group();

  private readonly terrain: TerrainSystem;

  private readonly reedGeometry: THREE.BufferGeometry;
  private readonly reedMaterial: THREE.MeshStandardMaterial;
  private readonly reedUniforms: {
    uWindTime: { value: number };
    uWindStrength: { value: number };
    uWindDir: { value: THREE.Vector2 };
  };
  private readonly reedMesh: THREE.InstancedMesh;
  private readonly reedRecords: ReedPlacement[] = [];

  private readonly padGeometry: THREE.BufferGeometry;
  private readonly padMaterial: THREE.MeshStandardMaterial;
  private readonly padMesh: THREE.InstancedMesh;
  private readonly padRecords: PadPlacement[] = [];

  private readonly blossomGeometry: THREE.BufferGeometry | null = null;
  private readonly blossomMaterial: THREE.MeshStandardMaterial | null = null;
  private readonly blossomMesh: THREE.InstancedMesh | null = null;
  private readonly blossomIndices: number[] = [];

  private readonly pebbleGeometry: THREE.BufferGeometry;
  private readonly pebbleMaterial: THREE.MeshStandardMaterial;
  private readonly pebbleMesh: THREE.InstancedMesh;
  private readonly pebbleRecords: PebblePlacement[] = [];

  private readonly fishGeometry: THREE.BufferGeometry;
  private readonly fishMaterial: THREE.MeshStandardMaterial;
  private readonly fishTimeUniform = { value: 0 };
  private readonly fishMesh: THREE.InstancedMesh;
  private readonly fishSchools: FishSchool[] = [];
  private readonly fishRecords: FishRecord[] = [];
  private activeFishCount = 0;

  private readonly dragonflyGeometry: THREE.BufferGeometry;
  private readonly dragonflyMaterial: THREE.MeshStandardMaterial;
  private readonly dragonflyTimeUniform = { value: 0 };
  private readonly dragonflyMesh: THREE.InstancedMesh;
  private readonly dragonflyRecords: DragonflyRecord[] = [];
  private activeDragonflyCount = 0;

  private activePadCount = 0;
  private lastWaterLevel = Number.NaN;
  private lastPadBobUpdate = -Infinity;

  private readonly tempPos = new THREE.Vector3();
  private readonly tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tempQuat = new THREE.Quaternion();
  private readonly tempScale = new THREE.Vector3();
  private readonly tempMat = new THREE.Matrix4();
  private readonly tempColor = new THREE.Color();
  private readonly flowScratch = new THREE.Vector2();

  constructor(
    terrain: TerrainSystem,
    era: EraConfig,
    seed: string,
    quality: QualityPresetConfig,
  ) {
    this.terrain = terrain;
    this.group.name = 'LivingWaterfront';

    const rng = new SeededRandom(`${seed}::waterfront::${era.id}`);
    const lake = terrain.getLakeInfo();
    const river = terrain.getRiverPath();
    const palette = terrain.getSoilPalette();

    // 1. Shoreline Reeds & Horsetails
    this.reedGeometry = createReedTuftGeometry();
    const { material: reedMat, uniforms: reedUniforms } = createReedMaterial();
    this.reedMaterial = reedMat;
    this.reedUniforms = reedUniforms;
    this.generateReeds(rng.fork('reeds'), lake, river);
    this.reedMesh = new THREE.InstancedMesh(
      this.reedGeometry,
      this.reedMaterial,
      Math.max(1, this.reedRecords.length),
    );
    this.reedMesh.name = 'ShorelineReeds';
    this.reedMesh.receiveShadow = true;
    this.populateReeds(era);
    this.group.add(this.reedMesh);

    // 2. Floating Aquatic Lily Pads (+ Cretaceous-only water blossoms)
    this.padGeometry = createLilyPadGeometry();
    this.padMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.48,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    this.generatePads(rng.fork('pads'), lake, era.rules.allowFlowers);
    this.padMesh = new THREE.InstancedMesh(
      this.padGeometry,
      this.padMaterial,
      Math.max(1, this.padRecords.length),
    );
    this.padMesh.name = 'AquaticPads';
    this.padMesh.receiveShadow = true;
    this.padMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.colorPads(era);
    this.group.add(this.padMesh);

    if (era.rules.allowFlowers && this.blossomIndices.length > 0) {
      this.blossomGeometry = createWaterBlossomGeometry();
      this.blossomMaterial = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.55,
        metalness: 0.02,
        side: THREE.DoubleSide,
      });
      this.blossomMesh = new THREE.InstancedMesh(
        this.blossomGeometry,
        this.blossomMaterial,
        this.blossomIndices.length,
      );
      this.blossomMesh.name = 'AquaticBlossoms';
      this.blossomMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      const blossomRng = rng.fork('blossom-tint');
      const pink = new THREE.Color('#f7d4df');
      const ivory = new THREE.Color('#fbf7e6');
      for (let i = 0; i < this.blossomIndices.length; i += 1) {
        this.tempColor.copy(ivory).lerp(pink, blossomRng.range(0, 0.75));
        this.blossomMesh.setColorAt(i, this.tempColor);
      }
      if (this.blossomMesh.instanceColor) {
        this.blossomMesh.instanceColor.needsUpdate = true;
      }
      this.group.add(this.blossomMesh);
    }

    // 3. Underwater River & Lakebed Pebbles
    this.pebbleGeometry = createPebbleGeometry();
    this.pebbleMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.52, // smooth wet river cobbles
      metalness: 0.06,
    });
    this.generatePebbles(rng.fork('pebbles'), lake, river);
    this.pebbleMesh = new THREE.InstancedMesh(
      this.pebbleGeometry,
      this.pebbleMaterial,
      Math.max(1, this.pebbleRecords.length),
    );
    this.pebbleMesh.name = 'UnderwaterPebbles';
    this.pebbleMesh.receiveShadow = true;
    this.populatePebbles(palette.rock, palette.shore, palette.waterbed);
    this.group.add(this.pebbleMesh);

    // 4. Schooling Shallow-Water Fish
    this.fishGeometry = createFishGeometry();
    this.fishMaterial = createFishMaterial(this.fishTimeUniform);
    this.generateFishSchools(rng.fork('fish'), lake);
    this.fishMesh = new THREE.InstancedMesh(
      this.fishGeometry,
      this.fishMaterial,
      Math.max(1, this.fishRecords.length),
    );
    this.fishMesh.name = 'SchoolingFish';
    this.fishMesh.frustumCulled = false;
    this.fishMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.colorFish(rng.fork('fish-tint'));
    this.group.add(this.fishMesh);

    // 5. Lakeside Dragonflies
    this.dragonflyGeometry = createDragonflyGeometry();
    this.dragonflyMaterial = createDragonflyMaterial(this.dragonflyTimeUniform);
    this.generateDragonflies(rng.fork('dragonflies'), lake);
    this.dragonflyMesh = new THREE.InstancedMesh(
      this.dragonflyGeometry,
      this.dragonflyMaterial,
      Math.max(1, this.dragonflyRecords.length),
    );
    this.dragonflyMesh.name = 'LakesideDragonflies';
    this.dragonflyMesh.frustumCulled = false;
    this.dragonflyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.colorDragonflies(rng.fork('dragonfly-tint'));
    this.group.add(this.dragonflyMesh);

    this.applyQuality(quality);
    this.updatePadTransforms(0, terrain.getEffectiveWaterLevel());
  }

  getCounts(): {
    reeds: number;
    pads: number;
    blossoms: number;
    pebbles: number;
    fish: number;
    dragonflies: number;
  } {
    return {
      reeds: this.reedMesh.count,
      pads: this.padMesh.count,
      blossoms: this.blossomMesh ? this.blossomMesh.count : 0,
      pebbles: this.pebbleMesh.count,
      fish: this.activeFishCount,
      dragonflies: this.activeDragonflyCount,
    };
  }

  applyQuality(quality: QualityPresetConfig): void {
    const level = quality.level;

    this.reedMesh.count = Math.min(this.reedRecords.length, REED_BUDGET[level]);
    this.reedMesh.visible = this.reedMesh.count > 0;

    this.activePadCount = Math.min(this.padRecords.length, PAD_BUDGET[level]);
    this.padMesh.count = this.activePadCount;
    this.padMesh.visible = this.activePadCount > 0;

    if (this.blossomMesh) {
      let visibleBlossoms = 0;
      for (let i = 0; i < this.blossomIndices.length; i += 1) {
        if (this.blossomIndices[i] < this.activePadCount) {
          visibleBlossoms += 1;
        }
      }
      this.blossomMesh.count = visibleBlossoms;
      this.blossomMesh.visible = visibleBlossoms > 0;
    }

    this.pebbleMesh.count = Math.min(this.pebbleRecords.length, PEBBLE_BUDGET[level]);
    this.pebbleMesh.visible = this.pebbleMesh.count > 0;

    this.activeFishCount = Math.min(this.fishRecords.length, FISH_BUDGET[level]);
    this.fishMesh.count = this.activeFishCount;
    this.fishMesh.visible = this.activeFishCount > 0;

    this.activeDragonflyCount = Math.min(
      this.dragonflyRecords.length,
      DRAGONFLY_BUDGET[level],
    );
    this.dragonflyMesh.count = this.activeDragonflyCount;
    this.dragonflyMesh.visible = this.activeDragonflyCount > 0;
  }

  update(
    simTimeSeconds: number,
    weather: WeatherState,
    atmosphere: SkyAtmosphereOutput,
  ): void {
    const waterY = this.terrain.getEffectiveWaterLevel();

    // 1. Update wind uniforms for shoreline reeds
    this.reedUniforms.uWindTime.value = simTimeSeconds;
    this.reedUniforms.uWindStrength.value = weather.windStrength;
    this.reedUniforms.uWindDir.value.set(
      weather.windDirectionX,
      weather.windDirectionZ,
    );

    // 2. Gently bob floating pads & blossoms when water level or wave phase advances
    const waterMoved =
      Number.isNaN(this.lastWaterLevel) ||
      Math.abs(waterY - this.lastWaterLevel) > 0.004;
    if (waterMoved || Math.abs(simTimeSeconds - this.lastPadBobUpdate) >= 1 / 20) {
      this.updatePadTransforms(simTimeSeconds, waterY);
      this.lastWaterLevel = waterY;
      this.lastPadBobUpdate = simTimeSeconds;
    }

    // 3. Animate schooling shallow-water fish along gentle figure-8 lake orbits
    this.fishTimeUniform.value = simTimeSeconds;
    if (this.activeFishCount > 0 && this.fishSchools.length > 0) {
      for (let i = 0; i < this.activeFishCount; i += 1) {
        const f = this.fishRecords[i];
        const s = this.fishSchools[f.schoolIndex];
        const theta = simTimeSeconds * s.speed * s.clockwise + s.phase + f.offsetAngle;

        // Smooth figure-8 / elliptical cruise inside lake bay
        const x =
          s.centerX +
          Math.cos(theta) * (s.radiusX + f.offsetRadius) +
          Math.sin(theta * 2) * 1.1;
        const z =
          s.centerZ +
          Math.sin(theta) * (s.radiusZ + f.offsetRadius) * 0.88;

        // Analytical tangent for forward heading
        const dx =
          (-Math.sin(theta) * (s.radiusX + f.offsetRadius) +
            Math.cos(theta * 2) * 2.2) *
          s.clockwise;
        const dz = Math.cos(theta) * (s.radiusZ + f.offsetRadius) * 0.88 * s.clockwise;
        const heading = Math.atan2(dx, dz);

        const bedY = this.terrain.getHeightAt(x, z);
        const minFishY = bedY + 0.16;
        const maxFishY = waterY - 0.16;
        const desiredY =
          waterY - s.depthOffset + f.offsetY + Math.sin(simTimeSeconds * 1.6 + f.wobblePhase) * 0.06;

        // Hide fish cleanly if dry season shrinks water too thin at this point
        if (maxFishY <= minFishY + 0.03) {
          this.tempScale.setScalar(0.0001);
          this.tempPos.set(x, bedY - 1, z);
        } else {
          const y = THREE.MathUtils.clamp(desiredY, minFishY, maxFishY);
          this.tempPos.set(x, y, z);
          this.tempScale.setScalar(f.scale);
        }

        this.tempEuler.set(0, heading, 0);
        this.tempQuat.setFromEuler(this.tempEuler);
        this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
        this.fishMesh.setMatrixAt(i, this.tempMat);
      }
      this.fishMesh.instanceMatrix.needsUpdate = true;
    }

    // 4. Animate iridescent lakeside dragonflies during calm daylight/twilight
    this.dragonflyTimeUniform.value = simTimeSeconds;
    const dragonflyActive =
      this.activeDragonflyCount > 0 &&
      atmosphere.sunlightLevel > 0.16 &&
      weather.rainIntensity < 0.35;
    this.dragonflyMesh.visible = dragonflyActive;

    if (dragonflyActive) {
      for (let i = 0; i < this.activeDragonflyCount; i += 1) {
        const d = this.dragonflyRecords[i];
        const t = simTimeSeconds * d.speed + d.phase;
        // Stop-and-dart cadence characteristic of real dragonflies
        const dart = t + Math.sin(t * d.dartFreq) * 0.42;

        const x = d.anchorX + Math.cos(dart) * d.orbitRx + Math.sin(dart * 2.1) * 0.65;
        const z = d.anchorZ + Math.sin(dart * 0.92) * d.orbitRz;
        const dx =
          -Math.sin(dart) * d.orbitRx + Math.cos(dart * 2.1) * 1.36;
        const dz = Math.cos(dart * 0.92) * d.orbitRz * 0.92;
        const heading = Math.atan2(dx, dz);

        const groundY = Math.max(waterY, this.terrain.getHeightAt(x, z));
        const hover =
          groundY + d.hoverHeight + Math.sin(simTimeSeconds * 3.4 + d.phase) * 0.18;

        this.tempPos.set(x, hover, z);
        this.tempEuler.set(0.06, heading, Math.sin(dart * 2.0) * 0.14);
        this.tempQuat.setFromEuler(this.tempEuler);
        this.tempScale.setScalar(d.scale);
        this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
        this.dragonflyMesh.setMatrixAt(i, this.tempMat);
      }
      this.dragonflyMesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    this.reedGeometry.dispose();
    this.reedMaterial.dispose();
    this.reedMesh.dispose();
    this.padGeometry.dispose();
    this.padMaterial.dispose();
    this.padMesh.dispose();
    this.blossomGeometry?.dispose();
    this.blossomMaterial?.dispose();
    this.blossomMesh?.dispose();
    this.pebbleGeometry.dispose();
    this.pebbleMaterial.dispose();
    this.pebbleMesh.dispose();
    this.fishGeometry.dispose();
    this.fishMaterial.dispose();
    this.fishMesh.dispose();
    this.dragonflyGeometry.dispose();
    this.dragonflyMaterial.dispose();
    this.dragonflyMesh.dispose();
  }

  private generateReeds(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
    river: ReturnType<TerrainSystem['getRiverPath']>,
  ): void {
    const maxCount = REED_BUDGET.high;
    const waterY = this.terrain.waterLevel;
    const limit = WORLD_HALF_SIZE - 8;

    const tryAddCluster = (cx: number, cz: number, count: number) => {
      for (let i = 0; i < count && this.reedRecords.length < maxCount; i += 1) {
        const x = cx + rng.range(-2.6, 2.6);
        const z = cz + rng.range(-2.6, 2.6);
        if (Math.abs(x) > limit || Math.abs(z) > limit) continue;

        const s = this.terrain.sampleAt(x, z);
        const relH = s.height - waterY;
        if (relH < -0.35 || relH > 0.68 || s.slope > 0.34) continue;

        const hScale = rng.range(0.68, 1.55);
        this.reedRecords.push({
          x,
          y: s.height - 0.06,
          z,
          scaleX: hScale * rng.range(0.75, 1.18),
          scaleY: hScale,
          rotY: rng.range(0, Math.PI * 2),
          leanX: rng.range(-0.12, 0.12),
          leanZ: rng.range(-0.12, 0.12),
          hueJitter: rng.next(),
        });
      }
    };

    // 1. Clusters hugging the lake perimeter
    const lakeClusters = 96;
    for (let k = 0; k < lakeClusters && this.reedRecords.length < maxCount * 0.68; k += 1) {
      const ang = (k / lakeClusters) * Math.PI * 2 + rng.range(-0.08, 0.08);
      // Probe radially around nominal lake radius to find exact shoreline margin
      for (let rStep = -12; rStep <= 16; rStep += 2.5) {
        const rad = lake.radius + rStep;
        const cx = lake.center.x + Math.cos(ang) * rad;
        const cz = lake.center.y + Math.sin(ang) * rad;
        const h = this.terrain.getHeightAt(cx, cz) - waterY;
        if (h >= -0.25 && h <= 0.55) {
          tryAddCluster(cx, cz, rng.int(6, 12));
          break;
        }
      }
    }

    // 2. Clusters lining calm valley riverbanks (downstream of waterfall, t > 0.24)
    for (let i = 0; i < river.length && this.reedRecords.length < maxCount; i += 2) {
      const node = river[i];
      if (node.t < 0.24 || node.t > 0.96) continue;
      const perpX = -node.tz;
      const perpZ = node.tx;
      for (const side of [-1, 1]) {
        if (!rng.chance(0.72)) continue;
        const offset = node.halfWidth * rng.range(0.88, 1.32);
        const cx = node.x + perpX * side * offset;
        const cz = node.z + perpZ * side * offset;
        tryAddCluster(cx, cz, rng.int(5, 9));
      }
    }
  }

  private populateReeds(era: EraConfig): void {
    const baseColor =
      era.id === 'triassic'
        ? new THREE.Color('#6a7234')
        : era.id === 'cretaceous'
          ? new THREE.Color('#478038')
          : new THREE.Color('#3f6c32');
    const tipWarm =
      era.id === 'triassic'
        ? new THREE.Color('#958246')
        : new THREE.Color('#709446');

    for (let i = 0; i < this.reedRecords.length; i += 1) {
      const r = this.reedRecords[i];
      this.tempPos.set(r.x, r.y, r.z);
      this.tempEuler.set(r.leanX, r.rotY, r.leanZ);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(r.scaleX, r.scaleY, r.scaleX);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.reedMesh.setMatrixAt(i, this.tempMat);

      this.tempColor
        .copy(baseColor)
        .lerp(tipWarm, r.hueJitter * 0.55)
        .multiplyScalar(0.82 + r.hueJitter * 0.34);
      this.reedMesh.setColorAt(i, this.tempColor);
    }
    this.reedMesh.instanceMatrix.needsUpdate = true;
    if (this.reedMesh.instanceColor) {
      this.reedMesh.instanceColor.needsUpdate = true;
    }
  }

  private generatePads(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
    allowFlowers: boolean,
  ): void {
    const maxCount = PAD_BUDGET.high;
    const waterY = this.terrain.waterLevel;
    const coveClusters = 26;

    for (let c = 0; c < coveClusters && this.padRecords.length < maxCount; c += 1) {
      const ang = rng.range(0, Math.PI * 2);
      const rad = lake.radius * rng.range(0.55, 0.98);
      const cx = lake.center.x + Math.cos(ang) * rad;
      const cz = lake.center.y + Math.sin(ang) * rad;
      const depth = waterY - this.terrain.getHeightAt(cx, cz);
      if (depth < 0.25 || depth > 1.55) continue;

      this.terrain.getRiverFlowAt(cx, cz, this.flowScratch);
      if (this.flowScratch.lengthSq() > 0.14) continue; // calm coves only

      const patchSize = rng.int(7, 15);
      for (let i = 0; i < patchSize && this.padRecords.length < maxCount; i += 1) {
        const px = cx + rng.range(-3.6, 3.6);
        const pz = cz + rng.range(-3.6, 3.6);
        const pDepth = waterY - this.terrain.getHeightAt(px, pz);
        if (pDepth < 0.22 || pDepth > 1.65) continue;

        const padIdx = this.padRecords.length;
        const hasBlossom = allowFlowers && rng.chance(0.24);
        this.padRecords.push({
          x: px,
          z: pz,
          radius: rng.range(0.24, 0.52),
          rotY: rng.range(0, Math.PI * 2),
          phase: rng.range(0, Math.PI * 2),
          hasBlossom,
          shade: rng.range(0.76, 1.18),
        });
        if (hasBlossom) {
          this.blossomIndices.push(padIdx);
        }
      }
    }
  }

  private colorPads(era: EraConfig): void {
    const padTint =
      era.id === 'triassic'
        ? new THREE.Color('#4a662f')
        : era.id === 'cretaceous'
          ? new THREE.Color('#397836')
          : new THREE.Color('#326331');

    for (let i = 0; i < this.padRecords.length; i += 1) {
      this.tempColor.copy(padTint).multiplyScalar(this.padRecords[i].shade);
      this.padMesh.setColorAt(i, this.tempColor);
    }
    if (this.padMesh.instanceColor) {
      this.padMesh.instanceColor.needsUpdate = true;
    }
  }

  private updatePadTransforms(simTimeSeconds: number, waterY: number): void {
    const count = this.activePadCount;
    for (let i = 0; i < count; i += 1) {
      const p = this.padRecords[i];
      const bob = Math.sin(simTimeSeconds * 1.45 + p.phase) * 0.015;
      const tilt = Math.cos(simTimeSeconds * 1.2 + p.phase) * 0.04;
      this.tempPos.set(p.x, waterY + 0.025 + bob, p.z);
      this.tempEuler.set(tilt, p.rotY, -tilt * 0.7);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(p.radius, 1, p.radius);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.padMesh.setMatrixAt(i, this.tempMat);
    }
    this.padMesh.instanceMatrix.needsUpdate = true;

    if (this.blossomMesh && this.blossomMesh.count > 0) {
      let bIdx = 0;
      for (let i = 0; i < this.blossomIndices.length; i += 1) {
        const padIdx = this.blossomIndices[i];
        if (padIdx >= count) continue;
        const p = this.padRecords[padIdx];
        const bob = Math.sin(simTimeSeconds * 1.45 + p.phase) * 0.015;
        this.tempPos.set(p.x, waterY + 0.045 + bob, p.z);
        this.tempEuler.set(0, p.rotY + 0.7, 0);
        this.tempQuat.setFromEuler(this.tempEuler);
        const s = p.radius * 0.44;
        this.tempScale.set(s, s, s);
        this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
        this.blossomMesh.setMatrixAt(bIdx++, this.tempMat);
      }
      this.blossomMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private generatePebbles(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
    river: ReturnType<TerrainSystem['getRiverPath']>,
  ): void {
    const maxCount = PEBBLE_BUDGET.high;
    const waterY = this.terrain.waterLevel;

    // Lakebed shallow margin cobbles
    const lakeAttempts = maxCount * 3;
    for (let k = 0; k < lakeAttempts && this.pebbleRecords.length < maxCount * 0.6; k += 1) {
      const ang = rng.range(0, Math.PI * 2);
      const rad = lake.radius * rng.range(0.55, 1.08);
      const x = lake.center.x + Math.cos(ang) * rad;
      const z = lake.center.y + Math.sin(ang) * rad;
      const h = this.terrain.getHeightAt(x, z);
      const depth = waterY - h;
      if (depth < 0.06 || depth > 1.55) continue;

      const r = rng.range(0.14, 0.46);
      this.pebbleRecords.push({
        x,
        y: h - r * 0.14,
        z,
        sx: r * rng.range(0.85, 1.35),
        sy: r * rng.range(0.32, 0.56),
        sz: r * rng.range(0.8, 1.28),
        rotY: rng.range(0, Math.PI * 2),
        tiltX: rng.range(-0.15, 0.15),
        tiltZ: rng.range(-0.15, 0.15),
        tone: rng.next(),
      });
    }

    // Shallow riverbed cobbles along lower river
    for (let i = 0; i < river.length && this.pebbleRecords.length < maxCount; i += 1) {
      const node = river[i];
      if (node.t < 0.22) continue;
      const perpX = -node.tz;
      const perpZ = node.tx;
      const perNode = rng.int(2, 5);
      for (let j = 0; j < perNode && this.pebbleRecords.length < maxCount; j += 1) {
        const side = rng.range(-1, 1) * node.halfWidth * 0.92;
        const along = rng.range(-2.2, 2.2);
        const x = node.x + perpX * side + node.tx * along;
        const z = node.z + perpZ * side + node.tz * along;
        const h = this.terrain.getHeightAt(x, z);
        const depth = waterY - h;
        if (depth < 0.05 || depth > 1.7) continue;

        const r = rng.range(0.16, 0.52);
        this.pebbleRecords.push({
          x,
          y: h - r * 0.16,
          z,
          sx: r * rng.range(0.85, 1.32),
          sy: r * rng.range(0.3, 0.54),
          sz: r * rng.range(0.8, 1.25),
          rotY: rng.range(0, Math.PI * 2),
          tiltX: rng.range(-0.16, 0.16),
          tiltZ: rng.range(-0.16, 0.16),
          tone: rng.next(),
        });
      }
    }
  }

  private populatePebbles(
    rock: THREE.Color,
    shore: THREE.Color,
    waterbed: THREE.Color,
  ): void {
    for (let i = 0; i < this.pebbleRecords.length; i += 1) {
      const p = this.pebbleRecords[i];
      this.tempPos.set(p.x, p.y, p.z);
      this.tempEuler.set(p.tiltX, p.rotY, p.tiltZ);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(p.sx, p.sy, p.sz);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.pebbleMesh.setMatrixAt(i, this.tempMat);

      this.tempColor
        .copy(rock)
        .lerp(shore, p.tone * 0.5)
        .lerp(waterbed, 0.25)
        .multiplyScalar(0.75 + p.tone * 0.45);
      this.pebbleMesh.setColorAt(i, this.tempColor);
    }
    this.pebbleMesh.instanceMatrix.needsUpdate = true;
    if (this.pebbleMesh.instanceColor) {
      this.pebbleMesh.instanceColor.needsUpdate = true;
    }
  }

  private generateFishSchools(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
  ): void {
    const waterY = this.terrain.waterLevel;
    const schoolTargets = 6;

    for (let k = 0; k < 40 && this.fishSchools.length < schoolTargets; k += 1) {
      const ang = (k / schoolTargets) * Math.PI * 2 + rng.range(-0.4, 0.4);
      const rad = lake.radius * rng.range(0.24, 0.68);
      const cx = lake.center.x + Math.cos(ang) * rad;
      const cz = lake.center.y + Math.sin(ang) * rad;
      const depth = waterY - this.terrain.getHeightAt(cx, cz);
      if (depth < 0.85) continue;

      this.fishSchools.push({
        centerX: cx,
        centerZ: cz,
        radiusX: rng.range(3.2, 6.2),
        radiusZ: rng.range(2.8, 5.5),
        speed: rng.range(0.22, 0.36),
        phase: rng.range(0, Math.PI * 2),
        depthOffset: rng.range(0.32, Math.min(0.82, depth * 0.52)),
        clockwise: rng.chance(0.5) ? 1 : -1,
      });
    }

    if (this.fishSchools.length === 0) {
      this.fishSchools.push({
        centerX: lake.center.x,
        centerZ: lake.center.y,
        radiusX: 5,
        radiusZ: 4.5,
        speed: 0.28,
        phase: 0,
        depthOffset: 0.45,
        clockwise: 1,
      });
    }

    const maxFish = FISH_BUDGET.high;
    for (let i = 0; i < maxFish; i += 1) {
      this.fishRecords.push({
        schoolIndex: i % this.fishSchools.length,
        offsetAngle: rng.range(-0.38, 0.38),
        offsetRadius: rng.range(-1.45, 1.45),
        offsetY: rng.range(-0.14, 0.14),
        scale: rng.range(0.28, 0.48),
        wobblePhase: rng.range(0, Math.PI * 2),
      });
    }
  }

  private colorFish(rng: SeededRandom): void {
    const silver = new THREE.Color('#9ab6bd');
    const goldTeal = new THREE.Color('#6f998f');
    const bronze = new THREE.Color('#a89b74');
    for (let i = 0; i < this.fishRecords.length; i += 1) {
      const pick = rng.next();
      this.tempColor
        .copy(pick < 0.55 ? silver : pick < 0.82 ? goldTeal : bronze)
        .multiplyScalar(rng.range(0.85, 1.15));
      this.fishMesh.setColorAt(i, this.tempColor);
    }
    if (this.fishMesh.instanceColor) {
      this.fishMesh.instanceColor.needsUpdate = true;
    }
  }

  private generateDragonflies(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
  ): void {
    const maxCount = DRAGONFLY_BUDGET.high;
    for (let i = 0; i < maxCount; i += 1) {
      let ax: number;
      let az: number;
      if (this.reedRecords.length > 0 && rng.chance(0.78)) {
        const reed = this.reedRecords[rng.int(0, this.reedRecords.length - 1)];
        ax = reed.x;
        az = reed.z;
      } else {
        const ang = rng.range(0, Math.PI * 2);
        const rad = lake.radius * rng.range(0.75, 1.05);
        ax = lake.center.x + Math.cos(ang) * rad;
        az = lake.center.y + Math.sin(ang) * rad;
      }

      this.dragonflyRecords.push({
        anchorX: ax,
        anchorZ: az,
        orbitRx: rng.range(1.4, 3.8),
        orbitRz: rng.range(1.4, 3.8),
        hoverHeight: rng.range(0.45, 1.65),
        speed: rng.range(0.65, 1.35),
        phase: rng.range(0, Math.PI * 2),
        dartFreq: rng.range(1.5, 2.8),
        scale: rng.range(0.24, 0.36), // visible Mesozoic Meganeura-inspired scale
      });
    }
  }

  private colorDragonflies(rng: SeededRandom): void {
    const palette = [
      new THREE.Color('#34c9d6'), // iridescent cyan
      new THREE.Color('#47c47a'), // emerald hawker
      new THREE.Color('#e0a63b'), // amber skimmer
      new THREE.Color('#5a92eb'), // cobalt darner
    ];
    for (let i = 0; i < this.dragonflyRecords.length; i += 1) {
      this.tempColor
        .copy(rng.pick(palette))
        .multiplyScalar(rng.range(0.88, 1.15));
      this.dragonflyMesh.setColorAt(i, this.tempColor);
    }
    if (this.dragonflyMesh.instanceColor) {
      this.dragonflyMesh.instanceColor.needsUpdate = true;
    }
  }
}

function createReedTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const sway: number[] = [];
  const indices: number[] = [];

  const bladeCount = 7;
  const segs = 4;

  for (let b = 0; b < bladeCount; b += 1) {
    const ang = (b / bladeCount) * Math.PI * 2 + (b % 2) * 0.28;
    const dirX = Math.cos(ang);
    const dirZ = Math.sin(ang);
    const perpX = -dirZ;
    const perpZ = dirX;
    const baseOffset = 0.04 + (b % 3) * 0.045;
    const height = 0.72 + ((b * 37) % 10) * 0.048;
    const arch = 0.14 + (b % 3) * 0.08;
    const halfWidthBase = 0.038;

    const startIdx = positions.length / 3;
    for (let s = 0; s <= segs; s += 1) {
      const t = s / segs;
      const w = halfWidthBase * (1 - t * 0.88);
      const y = t * height;
      const out = baseOffset + t * t * arch;
      const cx = dirX * out;
      const cz = dirZ * out;

      // Root darkened by mud AO, sunlit brighter tips
      const shade = 0.45 + t * 0.68;
      const tipGolden = t > 0.82 ? 1.14 : 1.0;

      for (const side of [-1, 1]) {
        positions.push(cx + perpX * side * w, y, cz + perpZ * side * w);
        normals.push(dirX * 0.55, 0.83, dirZ * 0.55);
        colors.push(shade * tipGolden, shade, shade * 0.86);
        sway.push(t * t);
      }
    }

    for (let s = 0; s < segs; s += 1) {
      const a = startIdx + s * 2;
      const b0 = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b0, c, b0, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('aSwayWeight', new THREE.Float32BufferAttribute(sway, 1));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function createReedMaterial(): {
  material: THREE.MeshStandardMaterial;
  uniforms: {
    uWindTime: { value: number };
    uWindStrength: { value: number };
    uWindDir: { value: THREE.Vector2 };
  };
} {
  const uniforms = {
    uWindTime: { value: 0 },
    uWindStrength: { value: 0.45 },
    uWindDir: { value: new THREE.Vector2(0.85, 0.52) },
  };

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  material.customProgramCacheKey = () => 'waterfront-reed-wind-v1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = uniforms.uWindTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.uniforms.uWindDir = uniforms.uWindDir;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uWindTime;
uniform float uWindStrength;
uniform vec2 uWindDir;
attribute float aSwayWeight;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
if (aSwayWeight > 0.001 && uWindStrength > 0.001) {
  vec2 wPos = position.xz;
  #ifdef USE_INSTANCING
    wPos = instanceMatrix[3].xz;
  #endif
  float gust = sin(dot(wPos, uWindDir) * 0.24 - uWindTime * 2.1) * 0.65 +
               sin(wPos.x * 0.53 - wPos.y * 0.41 + uWindTime * 3.4) * 0.35;
  float amp = (0.08 + uWindStrength * 0.16) * aSwayWeight;
  transformed.x += uWindDir.x * gust * amp;
  transformed.z += uWindDir.y * gust * amp;
  transformed.y -= abs(gust) * amp * 0.18;
}`,
      );
  };

  return { material, uniforms };
}

function createLilyPadGeometry(): THREE.BufferGeometry {
  const segments = 14;
  const startAngle = 0.24; // V-notch wedge
  const endAngle = Math.PI * 2 - 0.24;

  const positions: number[] = [0, 0.006, 0];
  const normals: number[] = [0, 1, 0];
  const colors: number[] = [0.72, 0.84, 0.68];
  const indices: number[] = [];

  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const ang = startAngle + (endAngle - startAngle) * t;
    const r = 1.0 + Math.sin(ang * 5) * 0.035;
    positions.push(Math.cos(ang) * r, 0.022, Math.sin(ang) * r);
    normals.push(0, 1, 0);
    // Subtle lighter leaf edge
    colors.push(0.95, 1.04, 0.88);
  }

  for (let i = 1; i <= segments; i += 1) {
    indices.push(0, i + 1, i);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function createWaterBlossomGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const petals = 8;
  for (let p = 0; p < petals; p += 1) {
    const ang = (p / petals) * Math.PI * 2;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const px = -s;
    const pz = c;
    const baseIdx = positions.length / 3;
    const lift = p % 2 === 0 ? 0.42 : 0.62;
    const reach = p % 2 === 0 ? 0.95 : 0.72;

    // 4 vertices forming a cupped lotus petal
    positions.push(
      c * 0.08, 0.04, s * 0.08,
      c * reach * 0.55 + px * 0.24, lift * 0.65, s * reach * 0.55 + pz * 0.24,
      c * reach * 0.55 - px * 0.24, lift * 0.65, s * reach * 0.55 - pz * 0.24,
      c * reach, lift, s * reach,
    );
    for (let k = 0; k < 4; k += 1) {
      normals.push(c * 0.25, 0.94, s * 0.25);
    }
    // Golden center stamen tint -> soft pale petal tip
    colors.push(
      1.0, 0.86, 0.42,
      1.0, 0.96, 0.98,
      1.0, 0.96, 0.98,
      1.0, 0.99, 1.0,
    );
    indices.push(baseIdx, baseIdx + 1, baseIdx + 3, baseIdx, baseIdx + 3, baseIdx + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function createPebbleGeometry(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const smooth = 1 + Math.sin(x * 3.1 - z * 2.7) * 0.08;
    pos.setXYZ(i, x * smooth, y, z * smooth);
    const light = clamp01(0.62 + y * 0.34);
    colors[i * 3] = light;
    colors[i * 3 + 1] = light;
    colors[i * 3 + 2] = light * 0.98;
  }
  geo.computeVertexNormals();
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function createFishGeometry(): THREE.BufferGeometry {
  // Streamlined fish oriented facing +Z, tail extending to -Z
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  // Body cross-section rings from nose (+0.65) to tail peduncle (-0.55)
  const rings: ReadonlyArray<[number, number, number]> = [
    [0.65, 0.015, 0.015],
    [0.42, 0.13, 0.18],
    [0.12, 0.17, 0.24],
    [-0.22, 0.11, 0.17],
    [-0.52, 0.035, 0.07],
  ];

  const sides = 6;
  for (let r = 0; r < rings.length; r += 1) {
    const [z, rx, ry] = rings[r];
    for (let s = 0; s < sides; s += 1) {
      const ang = (s / sides) * Math.PI * 2;
      const x = Math.cos(ang) * rx;
      const y = Math.sin(ang) * ry;
      positions.push(x, y, z);
      // Darker dorsal back, brighter silvery belly
      const belly = y < 0 ? 1.16 : 0.62;
      colors.push(belly * 0.94, belly * 1.0, belly * 1.04);
    }
  }

  for (let r = 0; r < rings.length - 1; r += 1) {
    for (let s = 0; s < sides; s += 1) {
      const ns = (s + 1) % sides;
      const a = r * sides + s;
      const b = r * sides + ns;
      const c = (r + 1) * sides + s;
      const d = (r + 1) * sides + ns;
      indices.push(a, c, b, b, c, d);
    }
  }

  // Forked caudal tail fin at -Z
  const tailBase = positions.length / 3;
  positions.push(
    0, 0.0, -0.50,
    0, 0.24, -0.92,
    0, 0.0, -0.74,
    0, -0.22, -0.90,
  );
  for (let k = 0; k < 4; k += 1) {
    colors.push(0.76, 0.84, 0.88);
  }
  indices.push(
    tailBase, tailBase + 1, tailBase + 2,
    tailBase, tailBase + 2, tailBase + 3,
    tailBase, tailBase + 2, tailBase + 1,
    tailBase, tailBase + 3, tailBase + 2,
  );

  // Dorsal fin
  const dorsalBase = positions.length / 3;
  positions.push(0, 0.20, 0.16, 0, 0.38, -0.06, 0, 0.16, -0.24);
  for (let k = 0; k < 3; k += 1) colors.push(0.68, 0.78, 0.8);
  indices.push(
    dorsalBase, dorsalBase + 1, dorsalBase + 2,
    dorsalBase, dorsalBase + 2, dorsalBase + 1,
  );

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createFishMaterial(timeUniform: { value: number }): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.3,
    metalness: 0.26,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'waterfront-fish-swim-v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSwimTime = timeUniform;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uSwimTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
float instPhase = 0.0;
#ifdef USE_INSTANCING
  instPhase = instanceMatrix[3].x * 0.7 + instanceMatrix[3].z * 0.9;
#endif
float tailWeight = clamp((0.25 - position.z) / 1.15, 0.0, 1.0);
transformed.x += sin(uSwimTime * 9.5 + instPhase - position.z * 5.2) * 0.14 * tailWeight * tailWeight;`,
      );
  };
  return mat;
}

function createDragonflyGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const wingMask: number[] = [];
  const indices: number[] = [];

  // Slender thorax + elongated abdomen along +Z -> -Z
  const bodyPts: ReadonlyArray<[number, number, number, number]> = [
    [0.0, 0.0, 0.28, 0.05],
    [0.0, 0.02, 0.12, 0.07],
    [0.0, 0.0, -0.10, 0.035],
    [0.0, -0.01, -0.62, 0.025],
  ];
  // Simple diamond prism for lightweight body
  for (let r = 0; r < bodyPts.length; r += 1) {
    const [cx, cy, cz, rad] = bodyPts[r];
    positions.push(
      cx, cy + rad, cz,
      cx + rad, cy, cz,
      cx, cy - rad, cz,
      cx - rad, cy, cz,
    );
    for (let k = 0; k < 4; k += 1) {
      colors.push(0.85, 0.98, 1.0);
      wingMask.push(0);
    }
  }
  for (let r = 0; r < bodyPts.length - 1; r += 1) {
    for (let s = 0; s < 4; s += 1) {
      const ns = (s + 1) % 4;
      const a = r * 4 + s;
      const b = r * 4 + ns;
      const c = (r + 1) * 4 + s;
      const d = (r + 1) * 4 + ns;
      indices.push(a, c, b, b, c, d);
    }
  }

  // Four slender outstretched dragonfly wings (forewings + hindwings)
  const addWing = (sign: number, zFront: number, zBack: number, span: number) => {
    const idx = positions.length / 3;
    positions.push(
      sign * 0.04, 0.04, zFront,
      sign * span, 0.07, zFront - 0.04,
      sign * span * 0.92, 0.06, zBack,
      sign * 0.04, 0.04, zBack,
    );
    for (let k = 0; k < 4; k += 1) {
      colors.push(0.92, 0.98, 1.0);
      wingMask.push(k === 1 || k === 2 ? sign : 0);
    }
    indices.push(idx, idx + 1, idx + 2, idx, idx + 2, idx + 3);
  };

  addWing(1, 0.16, 0.04, 0.68);
  addWing(-1, 0.16, 0.04, 0.68);
  addWing(1, 0.02, -0.10, 0.62);
  addWing(-1, 0.02, -0.10, 0.62);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('aWingSide', new THREE.Float32BufferAttribute(wingMask, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createDragonflyMaterial(timeUniform: { value: number }): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.25,
    metalness: 0.45,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'waterfront-dragonfly-wings-v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFlutterTime = timeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uFlutterTime;\nattribute float aWingSide;',
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
if (abs(aWingSide) > 0.5) {
  float instPhase = 0.0;
  #ifdef USE_INSTANCING
    instPhase = instanceMatrix[3].x * 2.1 + instanceMatrix[3].z * 1.7;
  #endif
  transformed.y += sin(uFlutterTime * 46.0 + instPhase) * 0.22;
}`,
      );
  };
  return mat;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}
