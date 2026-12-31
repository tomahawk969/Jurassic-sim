import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  EraConfig,
  EraId,
  QualityLevel,
  QualityPresetConfig,
  WeatherState,
} from '../data/types';
import type { SkyAtmosphereOutput } from './sky';
import { RiverPathNode, TerrainSystem, WORLD_HALF_SIZE } from './terrain';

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

interface KelpPlacement {
  x: number;
  y: number;
  z: number;
  scaleX: number;
  scaleY: number;
  rotY: number;
  localFlowX: number;
  localFlowZ: number;
  depthNorm: number;
  tone: number;
}

interface BoulderPlacement {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rotY: number;
  tiltX: number;
  tiltZ: number;
  mossWeight: number;
  tone: number;
}

interface DriftwoodPlacement {
  x: number;
  y: number;
  z: number;
  lengthScale: number;
  radiusScale: number;
  rotY: number;
  pitchX: number;
  rollZ: number;
  tone: number;
}

interface FishSchool {
  kind: 'lake' | 'river';
  centerX: number;
  centerZ: number;
  radiusX: number;
  radiusZ: number;
  startIdx: number;
  endIdx: number;
  reachLength: number;
  lateralAmp: number;
  speed: number;
  phase: number;
  depthFraction: number;
  minBedClearance: number;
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

interface GodRayPlacement {
  x: number;
  z: number;
  width: number;
  depthLen: number;
  rotY: number;
  phase: number;
  intensity: number;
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
  low: 220,
  medium: 480,
  high: 900,
};

const KELP_BUDGET: Record<QualityLevel, number> = {
  low: 180,
  medium: 420,
  high: 850,
};

const BOULDER_BUDGET: Record<QualityLevel, number> = {
  low: 80,
  medium: 180,
  high: 320,
};

const DRIFTWOOD_BUDGET: Record<QualityLevel, number> = {
  low: 25,
  medium: 55,
  high: 95,
};

const FISH_BUDGET: Record<QualityLevel, number> = {
  low: 36,
  medium: 72,
  high: 120,
};

const DRAGONFLY_BUDGET: Record<QualityLevel, number> = {
  low: 12,
  medium: 26,
  high: 42,
};

const GODRAY_BUDGET: Record<QualityLevel, number> = {
  low: 14,
  medium: 26,
  high: 42,
};

/**
 * Living waterfront and underwater freshwater ecosystem along lake coves,
 * valley riverbanks, and deep river/lake basins:
 * - Wind-swaying shoreline reeds & horsetails
 * - Floating aquatic lily pads (plus paleobotanically accurate Cretaceous water blossoms)
 * - Smooth water-worn underwater pebbles visible through clear shallow water
 * - Current-swaying underwater aquatic weeds / river kelp beds
 * - Submerged mossy river boulders and sunken waterlogged driftwood logs
 * - Era-tuned instanced schooling fish cruising both river channels and lake bays
 * - Iridescent lakeside dragonflies darting over reeds in calm daytime weather
 */
export class LivingWaterfront {
  readonly group = new THREE.Group();

  private readonly terrain: TerrainSystem;
  private readonly riverPath: readonly RiverPathNode[];
  private readonly exclusionZones: readonly {
    x: number;
    z: number;
    radius: number;
    radiusSq: number;
  }[];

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

  private readonly kelpGeometry: THREE.BufferGeometry;
  private readonly kelpMaterial: THREE.MeshStandardMaterial;
  private readonly kelpUniforms: {
    uKelpTime: { value: number };
    uCurrentBoost: { value: number };
  };
  private readonly kelpMesh: THREE.InstancedMesh;
  private readonly kelpRecords: KelpPlacement[] = [];

  private readonly boulderGeometry: THREE.BufferGeometry;
  private readonly boulderMaterial: THREE.MeshStandardMaterial;
  private readonly boulderMesh: THREE.InstancedMesh;
  private readonly boulderRecords: BoulderPlacement[] = [];

  private readonly driftwoodGeometry: THREE.BufferGeometry;
  private readonly driftwoodMaterial: THREE.MeshStandardMaterial;
  private readonly driftwoodMesh: THREE.InstancedMesh;
  private readonly driftwoodRecords: DriftwoodPlacement[] = [];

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

  private readonly godRayGeometry: THREE.BufferGeometry;
  private readonly godRayMaterial: THREE.ShaderMaterial;
  private readonly godRayUniforms: {
    uTime: { value: number };
    uWaterLevel: { value: number };
    uSunStrength: { value: number };
    uSunColor: { value: THREE.Color };
    uCameraPos: { value: THREE.Vector3 };
    uRefractTilt: { value: THREE.Vector2 };
  };
  private readonly godRayMesh: THREE.InstancedMesh;
  private readonly godRayRecords: GodRayPlacement[] = [];
  private activeGodRayCount = 0;

  private activePadCount = 0;
  private lastWaterLevel = Number.NaN;
  private lastPadBobUpdate = -Infinity;

  private readonly tempPos = new THREE.Vector3();
  private readonly tempNormal = new THREE.Vector3();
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
    exclusionZones: ReadonlyArray<{ x: number; z: number; radius: number }> = [],
  ) {
    this.terrain = terrain;
    this.riverPath = terrain.getRiverPath();
    this.exclusionZones = exclusionZones.map((zone) => ({
      x: zone.x,
      z: zone.z,
      radius: zone.radius,
      radiusSq: zone.radius * zone.radius,
    }));
    this.group.name = 'LivingWaterfront';

    const rng = new SeededRandom(`${seed}::waterfront::${era.id}`);
    const lake = terrain.getLakeInfo();
    const river = this.riverPath;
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

    // 4. Underwater Aquatic Weeds / Current-Swaying River Kelp
    this.kelpGeometry = createUnderwaterKelpGeometry();
    const { material: kelpMat, uniforms: kelpUniforms } = createKelpMaterial();
    this.kelpMaterial = kelpMat;
    this.kelpUniforms = kelpUniforms;
    this.generateKelp(rng.fork('kelp'), lake, river);
    const kelpCapacity = Math.max(1, this.kelpRecords.length);
    const kelpFlowDirs = new Float32Array(kelpCapacity * 2);
    for (let i = 0; i < this.kelpRecords.length; i += 1) {
      kelpFlowDirs[i * 2] = this.kelpRecords[i].localFlowX;
      kelpFlowDirs[i * 2 + 1] = this.kelpRecords[i].localFlowZ;
    }
    this.kelpGeometry.setAttribute(
      'aFlowDir',
      new THREE.InstancedBufferAttribute(kelpFlowDirs, 2),
    );
    this.kelpMesh = new THREE.InstancedMesh(
      this.kelpGeometry,
      this.kelpMaterial,
      kelpCapacity,
    );
    this.kelpMesh.name = 'UnderwaterKelp';
    this.kelpMesh.receiveShadow = true;
    this.kelpMesh.frustumCulled = false;
    this.populateKelp(era);
    this.group.add(this.kelpMesh);

    // 5. Submerged Mossy Boulders
    this.boulderGeometry = createSubmergedBoulderGeometry();
    this.boulderMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.68,
      metalness: 0.04,
    });
    this.generateSubmergedBoulders(rng.fork('boulders'), lake, river);
    this.boulderMesh = new THREE.InstancedMesh(
      this.boulderGeometry,
      this.boulderMaterial,
      Math.max(1, this.boulderRecords.length),
    );
    this.boulderMesh.name = 'SubmergedBoulders';
    this.boulderMesh.receiveShadow = true;
    this.boulderMesh.frustumCulled = false;
    this.populateBoulders(era, palette.rock, palette.waterbed);
    this.group.add(this.boulderMesh);

    // 6. Sunken Waterlogged Driftwood Logs
    this.driftwoodGeometry = createSunkenDriftwoodGeometry();
    this.driftwoodMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.02,
    });
    this.generateSunkenDriftwood(rng.fork('driftwood'), lake, river);
    this.driftwoodMesh = new THREE.InstancedMesh(
      this.driftwoodGeometry,
      this.driftwoodMaterial,
      Math.max(1, this.driftwoodRecords.length),
    );
    this.driftwoodMesh.name = 'SunkenDriftwood';
    this.driftwoodMesh.receiveShadow = true;
    this.driftwoodMesh.frustumCulled = false;
    this.populateDriftwood(era);
    this.group.add(this.driftwoodMesh);

    // 7. Era-Tuned Schooling Fish (Lake Bays & Deep River Channels)
    this.fishGeometry = createFishGeometry(era.id);
    this.fishMaterial = createFishMaterial(this.fishTimeUniform, era.id);
    this.generateFishSchools(rng.fork('fish'), lake, river, era.id);
    this.fishMesh = new THREE.InstancedMesh(
      this.fishGeometry,
      this.fishMaterial,
      Math.max(1, this.fishRecords.length),
    );
    this.fishMesh.name = 'SchoolingFish';
    this.fishMesh.frustumCulled = false;
    this.fishMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.colorFish(rng.fork('fish-tint'), era.id);
    this.group.add(this.fishMesh);

    // 8. Lakeside Dragonflies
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

    // 9. Underwater Sunlit God-Ray Shafts (visible only when camera is submerged during daytime)
    this.godRayGeometry = createGodRayShaftGeometry();
    const { material: godRayMat, uniforms: godRayUniforms } = createGodRayMaterial(
      terrain.waterLevel,
    );
    this.godRayMaterial = godRayMat;
    this.godRayUniforms = godRayUniforms;
    this.generateGodRays(rng.fork('godrays'), lake, river);
    const godRayCapacity = Math.max(1, this.godRayRecords.length);
    const godRayParams = new Float32Array(godRayCapacity * 2);
    for (let i = 0; i < this.godRayRecords.length; i += 1) {
      godRayParams[i * 2] = this.godRayRecords[i].phase;
      godRayParams[i * 2 + 1] = this.godRayRecords[i].intensity;
    }
    this.godRayGeometry.setAttribute(
      'aRayParams',
      new THREE.InstancedBufferAttribute(godRayParams, 2),
    );
    this.godRayMesh = new THREE.InstancedMesh(
      this.godRayGeometry,
      this.godRayMaterial,
      godRayCapacity,
    );
    this.godRayMesh.name = 'UnderwaterGodRays';
    this.godRayMesh.frustumCulled = false;
    this.godRayMesh.renderOrder = 3;
    this.godRayMesh.visible = false;
    this.populateGodRays(terrain.waterLevel);
    this.group.add(this.godRayMesh);

    this.applyQuality(quality);
    this.updatePadTransforms(0, terrain.getEffectiveWaterLevel());
  }

  getCounts(): {
    reeds: number;
    pads: number;
    blossoms: number;
    pebbles: number;
    kelp: number;
    boulders: number;
    driftwood: number;
    fish: number;
    dragonflies: number;
    godRays: number;
  } {
    return {
      reeds: this.reedMesh.count,
      pads: this.padMesh.count,
      blossoms: this.blossomMesh ? this.blossomMesh.count : 0,
      pebbles: this.pebbleMesh.count,
      kelp: this.kelpMesh.count,
      boulders: this.boulderMesh.count,
      driftwood: this.driftwoodMesh.count,
      fish: this.activeFishCount,
      dragonflies: this.activeDragonflyCount,
      godRays: this.activeGodRayCount,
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

    this.kelpMesh.count = Math.min(this.kelpRecords.length, KELP_BUDGET[level]);
    this.kelpMesh.visible = this.kelpMesh.count > 0;

    this.boulderMesh.count = Math.min(this.boulderRecords.length, BOULDER_BUDGET[level]);
    this.boulderMesh.visible = this.boulderMesh.count > 0;

    this.driftwoodMesh.count = Math.min(this.driftwoodRecords.length, DRIFTWOOD_BUDGET[level]);
    this.driftwoodMesh.visible = this.driftwoodMesh.count > 0;

    this.activeFishCount = Math.min(this.fishRecords.length, FISH_BUDGET[level]);
    this.fishMesh.count = this.activeFishCount;
    this.fishMesh.visible = this.activeFishCount > 0;

    this.activeDragonflyCount = Math.min(
      this.dragonflyRecords.length,
      DRAGONFLY_BUDGET[level],
    );
    this.dragonflyMesh.count = this.activeDragonflyCount;
    this.dragonflyMesh.visible = this.activeDragonflyCount > 0;

    this.activeGodRayCount = Math.min(
      this.godRayRecords.length,
      GODRAY_BUDGET[level],
    );
    this.godRayMesh.count = this.activeGodRayCount;
    if (this.activeGodRayCount === 0) {
      this.godRayMesh.visible = false;
    }
  }

  update(
    simTimeSeconds: number,
    weather: WeatherState,
    atmosphere: SkyAtmosphereOutput,
    cameraPosition?: THREE.Vector3,
    sunDirection?: THREE.Vector3,
  ): void {
    const waterY = this.terrain.getEffectiveWaterLevel();

    // 1. Update wind uniforms for shoreline reeds and current uniforms for underwater kelp
    this.reedUniforms.uWindTime.value = simTimeSeconds;
    this.reedUniforms.uWindStrength.value = weather.windStrength;
    this.reedUniforms.uWindDir.value.set(
      weather.windDirectionX,
      weather.windDirectionZ,
    );

    this.kelpUniforms.uKelpTime.value = simTimeSeconds;
    this.kelpUniforms.uCurrentBoost.value =
      weather.windStrength * 0.35 + weather.rainIntensity * 0.65;

    // 2. Gently bob floating pads & blossoms when water level or wave phase advances
    const waterMoved =
      Number.isNaN(this.lastWaterLevel) ||
      Math.abs(waterY - this.lastWaterLevel) > 0.004;
    if (waterMoved || Math.abs(simTimeSeconds - this.lastPadBobUpdate) >= 1 / 20) {
      this.updatePadTransforms(simTimeSeconds, waterY);
      this.lastWaterLevel = waterY;
      this.lastPadBobUpdate = simTimeSeconds;
    }

    // 3. Animate era-tuned schooling fish across both lake bays and deep river channels
    this.fishTimeUniform.value = simTimeSeconds;
    if (this.activeFishCount > 0 && this.fishSchools.length > 0) {
      const river = this.riverPath;
      const riverLen = river.length;

      for (let i = 0; i < this.activeFishCount; i += 1) {
        const f = this.fishRecords[i];
        const s = this.fishSchools[f.schoolIndex];

        let x: number;
        let z: number;
        let dx: number;
        let dz: number;

        if (s.kind === 'river' && riverLen >= 2) {
          const theta =
            simTimeSeconds * s.speed * s.clockwise + s.phase + f.offsetAngle * 0.45;
          const along = 0.5 + 0.5 * Math.sin(theta);
          const cross = Math.cos(theta) * s.lateralAmp + f.offsetRadius * 0.42;

          const fIdx = s.startIdx + along * (s.endIdx - s.startIdx);
          const idx0 = Math.max(0, Math.min(riverLen - 1, Math.floor(fIdx)));
          const idx1 = Math.min(riverLen - 1, idx0 + 1);
          const frac = fIdx - idx0;

          const n0 = river[idx0];
          const n1 = river[idx1];
          const nx = n0.x + (n1.x - n0.x) * frac;
          const nz = n0.z + (n1.z - n0.z) * frac;
          const txRaw = n0.tx + (n1.tx - n0.tx) * frac;
          const tzRaw = n0.tz + (n1.tz - n0.tz) * frac;
          const tLen = Math.hypot(txRaw, tzRaw) || 1;
          const tx = txRaw / tLen;
          const tz = tzRaw / tLen;
          const hw = n0.halfWidth + (n1.halfWidth - n0.halfWidth) * frac;

          const px = -tz;
          const pz = tx;
          const maxLat = Math.max(1.2, hw * 0.62);
          const lat = THREE.MathUtils.clamp(cross, -maxLat, maxLat);

          x = nx + px * lat;
          z = nz + pz * lat;

          const dAlong = 0.5 * Math.cos(theta) * s.clockwise * s.reachLength;
          const dCross = -Math.sin(theta) * s.clockwise * s.lateralAmp;
          dx = tx * dAlong + px * dCross;
          dz = tz * dAlong + pz * dCross;
        } else {
          const theta = simTimeSeconds * s.speed * s.clockwise + s.phase + f.offsetAngle;

          // Smooth figure-8 / elliptical cruise inside lake bay
          x =
            s.centerX +
            Math.cos(theta) * (s.radiusX + f.offsetRadius) +
            Math.sin(theta * 2) * 1.1;
          z =
            s.centerZ +
            Math.sin(theta) * (s.radiusZ + f.offsetRadius) * 0.88;

          // Analytical tangent for forward heading
          dx =
            (-Math.sin(theta) * (s.radiusX + f.offsetRadius) +
              Math.cos(theta * 2) * 2.2) *
            s.clockwise;
          dz =
            Math.cos(theta) * (s.radiusZ + f.offsetRadius) * 0.88 * s.clockwise;
        }

        const heading = Math.atan2(dx, dz);
        const bedY = this.terrain.getHeightAt(x, z);
        const localDepth = waterY - bedY;
        const minFishY = bedY + s.minBedClearance;
        const maxFishY = waterY - 0.18;

        // Hide fish cleanly if dry season or a shallow gravel ford makes water too thin here
        if (maxFishY <= minFishY + 0.03) {
          this.tempScale.setScalar(0.0001);
          this.tempPos.set(x, bedY - 1, z);
        } else {
          const bob = Math.sin(simTimeSeconds * 1.45 + f.wobblePhase) * 0.12;
          // In deep 8-18m basins, keep schools distributed through sunlit mid-to-deep water
          const effectiveDepth = Math.min(localDepth, 12.0);
          const desiredY = waterY - effectiveDepth * s.depthFraction + f.offsetY + bob;
          const y = THREE.MathUtils.clamp(desiredY, minFishY, maxFishY);
          this.tempPos.set(x, y, z);
          this.tempScale.setScalar(f.scale);
        }

        const pitch = Math.cos(simTimeSeconds * 1.45 + f.wobblePhase) * 0.04;
        this.tempEuler.set(pitch, heading, 0);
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

    // 5. Underwater sunlit god-ray shafts (strictly visible only when camera is underwater during daytime)
    const isCameraUnderwater =
      cameraPosition !== undefined &&
      cameraPosition.y < waterY - 0.05 &&
      this.terrain.getHeightAt(cameraPosition.x, cameraPosition.z) < waterY;
    const sunY = sunDirection
      ? sunDirection.y
      : Math.sin(Math.max(0, atmosphere.sunElevation));
    const cloudFade = 1 - Math.min(0.75, weather.cloudCover * 0.55 + weather.rainIntensity * 0.45);
    const sunStrength = clamp01(
      (atmosphere.sunlightLevel - 0.14) / 0.86,
    ) * clamp01((sunY - 0.05) / 0.45) * cloudFade;
    const showGodRays =
      this.activeGodRayCount > 0 && isCameraUnderwater && sunStrength > 0.03;
    this.godRayMesh.visible = showGodRays;

    if (showGodRays && cameraPosition) {
      this.godRayUniforms.uTime.value = simTimeSeconds;
      this.godRayUniforms.uWaterLevel.value = waterY;
      this.godRayUniforms.uSunStrength.value = sunStrength;
      this.godRayUniforms.uSunColor.value.copy(atmosphere.sunColor);
      this.godRayUniforms.uCameraPos.value.copy(cameraPosition);
      if (sunDirection) {
        // Snell refraction bends sunbeams steeper beneath the water surface (n = 1.333)
        const sinRefractX = -sunDirection.x / 1.333;
        const sinRefractZ = -sunDirection.z / 1.333;
        const cosRefract = Math.sqrt(
          Math.max(0.45, 1 - sinRefractX * sinRefractX - sinRefractZ * sinRefractZ),
        );
        this.godRayUniforms.uRefractTilt.value.set(
          THREE.MathUtils.clamp(sinRefractX / cosRefract, -0.36, 0.36),
          THREE.MathUtils.clamp(sinRefractZ / cosRefract, -0.36, 0.36),
        );
      } else {
        this.godRayUniforms.uRefractTilt.value.set(0.14, 0.08);
      }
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
    this.kelpGeometry.dispose();
    this.kelpMaterial.dispose();
    this.kelpMesh.dispose();
    this.boulderGeometry.dispose();
    this.boulderMaterial.dispose();
    this.boulderMesh.dispose();
    this.driftwoodGeometry.dispose();
    this.driftwoodMaterial.dispose();
    this.driftwoodMesh.dispose();
    this.fishGeometry.dispose();
    this.fishMaterial.dispose();
    this.fishMesh.dispose();
    this.dragonflyGeometry.dispose();
    this.dragonflyMaterial.dispose();
    this.dragonflyMesh.dispose();
    this.godRayGeometry.dispose();
    this.godRayMaterial.dispose();
    this.godRayMesh.dispose();
  }

  private isExcluded(x: number, z: number): boolean {
    for (let i = 0; i < this.exclusionZones.length; i += 1) {
      const zone = this.exclusionZones[i];
      const dx = x - zone.x;
      const dz = z - zone.z;
      if (dx * dx + dz * dz < zone.radiusSq) {
        return true;
      }
    }
    return false;
  }

  private generateReeds(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
    river: readonly RiverPathNode[],
  ): void {
    const maxCount = REED_BUDGET.high;
    const waterY = this.terrain.waterLevel;
    const limit = WORLD_HALF_SIZE - 8;

    const tryAddCluster = (cx: number, cz: number, count: number) => {
      for (let i = 0; i < count && this.reedRecords.length < maxCount; i += 1) {
        const x = cx + rng.range(-2.6, 2.6);
        const z = cz + rng.range(-2.6, 2.6);
        if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
        if (this.isExcluded(x, z)) continue;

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
      for (let rStep = -14; rStep <= 20; rStep += 2.5) {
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
    const coveCandidates = 52;

    // Probe radially along cove angles so shallow lily-pad shelves are located reliably
    // in both shallow (~2.5m) and deep (~6.8m) central lake basins.
    for (let c = 0; c < coveCandidates && this.padRecords.length < maxCount; c += 1) {
      const ang = (c / coveCandidates) * Math.PI * 2 + rng.range(-0.14, 0.14);
      let foundCx = 0;
      let foundCz = 0;
      let found = false;

      for (let radFrac = 1.12; radFrac >= 0.48; radFrac -= 0.05) {
        const rad = lake.radius * radFrac;
        const cx = lake.center.x + Math.cos(ang) * rad;
        const cz = lake.center.y + Math.sin(ang) * rad;
        const depth = waterY - this.terrain.getHeightAt(cx, cz);
        if (depth < 0.25 || depth > 1.75) continue;

        this.terrain.getRiverFlowAt(cx, cz, this.flowScratch);
        if (this.flowScratch.lengthSq() > 0.16) continue; // calm coves only

        foundCx = cx;
        foundCz = cz;
        found = true;
        break;
      }

      if (!found || !rng.chance(0.68)) continue;

      const patchSize = rng.int(7, 15);
      for (let i = 0; i < patchSize && this.padRecords.length < maxCount; i += 1) {
        const px = foundCx + rng.range(-3.6, 3.6);
        const pz = foundCz + rng.range(-3.6, 3.6);
        const pDepth = waterY - this.terrain.getHeightAt(px, pz);
        if (pDepth < 0.20 || pDepth > 1.95) continue;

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
    river: readonly RiverPathNode[],
  ): void {
    const maxCount = PEBBLE_BUDGET.high;
    const waterY = this.terrain.waterLevel;

    // Lakebed shallow-to-mid margin cobbles
    const lakeAttempts = maxCount * 5;
    for (let k = 0; k < lakeAttempts && this.pebbleRecords.length < maxCount * 0.56; k += 1) {
      const ang = rng.range(0, Math.PI * 2);
      const rad = lake.radius * rng.range(0.50, 1.14);
      const x = lake.center.x + Math.cos(ang) * rad;
      const z = lake.center.y + Math.sin(ang) * rad;
      const h = this.terrain.getHeightAt(x, z);
      const depth = waterY - h;
      if (depth < 0.06 || depth > 3.6) continue;

      const r = rng.range(0.14, 0.48);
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

    // Riverbed cobbles along bank shelves, clear channel margins, and gravel fords
    for (let pass = 0; pass < 2 && this.pebbleRecords.length < maxCount; pass += 1) {
      for (let i = 0; i < river.length && this.pebbleRecords.length < maxCount; i += 1) {
        const node = river[i];
        if (node.t < 0.22) continue;
        const perpX = -node.tz;
        const perpZ = node.tx;
        const perNode = rng.int(4, 8);
        for (let j = 0; j < perNode && this.pebbleRecords.length < maxCount; j += 1) {
          const side = rng.range(-1, 1) * node.halfWidth * 1.06;
          const along = rng.range(-2.6, 2.6);
          const x = node.x + perpX * side + node.tx * along;
          const z = node.z + perpZ * side + node.tz * along;
          const h = this.terrain.getHeightAt(x, z);
          const depth = waterY - h;
          if (depth < 0.05 || depth > 3.8) continue;

          const r = rng.range(0.16, 0.54);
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

  private generateKelp(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
    river: readonly RiverPathNode[],
  ): void {
    const maxCount = KELP_BUDGET.high;
    const waterY = this.terrain.waterLevel;
    const limit = WORLD_HALF_SIZE - 8;

    const tryAddKelp = (x: number, z: number): boolean => {
      if (this.kelpRecords.length >= maxCount) return false;
      if (Math.abs(x) > limit || Math.abs(z) > limit) return false;

      const s = this.terrain.sampleAt(x, z);
      const depth = waterY - s.height;
      // Root in lush clustered groves along 1.2-11.0m river & lagoon shelves
      if (depth < 1.2 || depth > 11.0 || s.slope > 0.64) return false;

      const maxSafeHeight = Math.max(0.55, depth - 0.65);
      const desiredHeight = rng.range(1.2, 4.8) * (0.48 + 0.52 * clamp01((depth - 1.2) / 6.5));
      const scaleY = Math.min(maxSafeHeight, Math.max(0.55, desiredHeight));
      const scaleX = rng.range(0.75, 1.25);
      const rotY = rng.range(0, Math.PI * 2);

      this.terrain.getRiverFlowAt(x, z, this.flowScratch);
      let fx = this.flowScratch.x;
      let fz = this.flowScratch.y;
      if (fx * fx + fz * fz < 0.005) {
        const driftAng = rng.range(0, Math.PI * 2);
        fx = Math.cos(driftAng) * 0.14;
        fz = Math.sin(driftAng) * 0.14;
      }

      // Rotate world-space flow into instance local XZ frame so vertex shader leans downstream
      const cosR = Math.cos(rotY);
      const sinR = Math.sin(rotY);
      const localFlowX = fx * cosR - fz * sinR;
      const localFlowZ = fx * sinR + fz * cosR;

      this.kelpRecords.push({
        x,
        y: s.height - 0.08,
        z,
        scaleX,
        scaleY,
        rotY,
        localFlowX,
        localFlowZ,
        depthNorm: clamp01((depth - 1.2) / 9.8),
        tone: rng.next(),
      });
      return true;
    };

    // 1. Lagoon mid-depth shelf kelp groves (1.2-11.0m ring around abyssal bowl)
    const lakeTarget = Math.floor(maxCount * 0.52);
    for (let c = 0; c < 150 && this.kelpRecords.length < lakeTarget; c += 1) {
      const ang = rng.range(0, Math.PI * 2);
      const rad = lake.radius * rng.range(0.42, 0.95);
      const cx = lake.center.x + Math.cos(ang) * rad;
      const cz = lake.center.y + Math.sin(ang) * rad;
      const centerDepth = waterY - this.terrain.getHeightAt(cx, cz);
      if (centerDepth < 1.2 || centerDepth > 11.0) continue;

      const patchSize = rng.int(8, 16);
      for (let i = 0; i < patchSize && this.kelpRecords.length < lakeTarget; i += 1) {
        tryAddKelp(cx + rng.range(-5.2, 5.2), cz + rng.range(-5.2, 5.2));
      }
    }

    // 2. Riverbed kelp groves swaying along widened river shelves & deep bends
    for (let pass = 0; pass < 3 && this.kelpRecords.length < maxCount; pass += 1) {
      for (let i = 0; i < river.length && this.kelpRecords.length < maxCount; i += 1) {
        const node = river[i];
        if (node.t < 0.22 || node.t > 0.97) continue;
        const perpX = -node.tz;
        const perpZ = node.tx;
        const tufts = rng.int(4, 8);
        for (let j = 0; j < tufts && this.kelpRecords.length < maxCount; j += 1) {
          const side = rng.range(-0.92, 0.92) * node.halfWidth;
          const along = rng.range(-3.5, 3.5);
          const x = node.x + perpX * side + node.tx * along;
          const z = node.z + perpZ * side + node.tz * along;
          tryAddKelp(x, z);
        }
      }
    }
  }

  private populateKelp(era: EraConfig): void {
    const baseColor =
      era.id === 'triassic'
        ? new THREE.Color('#3d5a27')
        : era.id === 'cretaceous'
          ? new THREE.Color('#2c6a38')
          : new THREE.Color('#255c35');
    const highlightColor =
      era.id === 'triassic'
        ? new THREE.Color('#6f7531')
        : era.id === 'cretaceous'
          ? new THREE.Color('#5a8e41')
          : new THREE.Color('#4b7e45');

    for (let i = 0; i < this.kelpRecords.length; i += 1) {
      const k = this.kelpRecords[i];
      this.tempPos.set(k.x, k.y, k.z);
      this.tempEuler.set(0, k.rotY, 0);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(k.scaleX, k.scaleY, k.scaleX);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.kelpMesh.setMatrixAt(i, this.tempMat);

      const depthShade = 0.72 + (1 - k.depthNorm) * 0.34;
      this.tempColor
        .copy(baseColor)
        .lerp(highlightColor, k.tone * 0.65)
        .multiplyScalar(depthShade * (0.86 + k.tone * 0.24));
      this.kelpMesh.setColorAt(i, this.tempColor);
    }
    this.kelpMesh.instanceMatrix.needsUpdate = true;
    if (this.kelpMesh.instanceColor) {
      this.kelpMesh.instanceColor.needsUpdate = true;
    }
  }

  private generateSubmergedBoulders(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
    river: readonly RiverPathNode[],
  ): void {
    const maxCount = BOULDER_BUDGET.high;
    const waterY = this.terrain.waterLevel;
    const limit = WORLD_HALF_SIZE - 8;

    const tryAddBoulder = (x: number, z: number): boolean => {
      if (this.boulderRecords.length >= maxCount) return false;
      if (Math.abs(x) > limit || Math.abs(z) > limit) return false;
      if (this.isExcluded(x, z)) return false;

      const s = this.terrain.sampleAt(x, z);
      const depth = waterY - s.height;
      if (depth < 0.72 || depth > 18.8 || s.slope > 0.56) return false;

      const maxR = Math.min(2.15, Math.max(0.45, (depth - 0.24) * 0.44));
      const minR = Math.min(0.42, maxR * 0.72);
      const r = rng.range(minR, maxR);
      const sx = r * rng.range(0.85, 1.45);
      const sy = r * rng.range(0.46, 0.78);
      const sz = r * rng.range(0.85, 1.38);

      // Keep boulder cleanly submerged beneath water surface
      if (s.height + sy * 1.12 > waterY - 0.14) return false;

      this.terrain.getNormalAt(x, z, this.tempNormal);
      const tiltX = THREE.MathUtils.clamp(this.tempNormal.z * 0.45, -0.28, 0.28);
      const tiltZ = THREE.MathUtils.clamp(-this.tempNormal.x * 0.45, -0.28, 0.28);

      this.boulderRecords.push({
        x,
        // Flattened boulder bottom sits around local -0.62 -> embeds solidly into riverbed silt
        y: s.height + sy * 0.28,
        z,
        sx,
        sy,
        sz,
        rotY: rng.range(0, Math.PI * 2),
        tiltX,
        tiltZ,
        mossWeight: rng.range(0.32, 0.85),
        tone: rng.next(),
      });
      return true;
    };

    // 1. Deep riverbed boulders along channel floor, shelves, and bends
    const riverTarget = Math.floor(maxCount * 0.54);
    for (let pass = 0; pass < 5 && this.boulderRecords.length < riverTarget; pass += 1) {
      for (let i = 0; i < river.length && this.boulderRecords.length < riverTarget; i += 1) {
        const node = river[i];
        if (node.t < 0.22 || node.t > 0.96) continue;
        if (!rng.chance(0.72)) continue;
        const perpX = -node.tz;
        const perpZ = node.tx;
        const side = rng.range(-0.88, 0.88) * node.halfWidth;
        const along = rng.range(-3.2, 3.2);
        tryAddBoulder(
          node.x + perpX * side + node.tx * along,
          node.z + perpZ * side + node.tz * along,
        );
      }
    }

    // 2. Submerged mossy lagoon boulders & rock outcrops
    const lakeAttempts = maxCount * 7;
    for (let k = 0; k < lakeAttempts && this.boulderRecords.length < maxCount; k += 1) {
      const ang = rng.range(0, Math.PI * 2);
      const rad = lake.radius * Math.sqrt(rng.range(0.03, 0.92));
      const x = lake.center.x + Math.cos(ang) * rad;
      const z = lake.center.y + Math.sin(ang) * rad;
      tryAddBoulder(x, z);
    }
  }

  private populateBoulders(
    era: EraConfig,
    rock: THREE.Color,
    waterbed: THREE.Color,
  ): void {
    const mossTint =
      era.id === 'triassic'
        ? new THREE.Color('#4a5c2e')
        : era.id === 'cretaceous'
          ? new THREE.Color('#376037')
          : new THREE.Color('#325636');

    for (let i = 0; i < this.boulderRecords.length; i += 1) {
      const b = this.boulderRecords[i];
      this.tempPos.set(b.x, b.y, b.z);
      this.tempEuler.set(b.tiltX, b.rotY, b.tiltZ);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(b.sx, b.sy, b.sz);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.boulderMesh.setMatrixAt(i, this.tempMat);

      this.tempColor
        .copy(rock)
        .lerp(waterbed, 0.36)
        .lerp(mossTint, b.mossWeight * 0.32)
        .multiplyScalar(0.74 + b.tone * 0.38);
      this.boulderMesh.setColorAt(i, this.tempColor);
    }
    this.boulderMesh.instanceMatrix.needsUpdate = true;
    if (this.boulderMesh.instanceColor) {
      this.boulderMesh.instanceColor.needsUpdate = true;
    }
  }

  private generateSunkenDriftwood(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
    river: readonly RiverPathNode[],
  ): void {
    const maxCount = DRIFTWOOD_BUDGET.high;
    const waterY = this.terrain.waterLevel;
    const limit = WORLD_HALF_SIZE - 10;

    const tryAddLog = (x: number, z: number, rotY: number): boolean => {
      if (this.driftwoodRecords.length >= maxCount) return false;
      if (Math.abs(x) > limit || Math.abs(z) > limit) return false;
      if (this.isExcluded(x, z)) return false;

      const s = this.terrain.sampleAt(x, z);
      const depth = waterY - s.height;
      if (depth < 0.8 || depth > 18.8 || s.slope > 0.48) return false;

      const lengthScale = rng.range(0.78, 1.55);
      const radiusScale = rng.range(0.78, 1.32);
      const halfLen = 1.6 * lengthScale;
      const dirX = Math.sin(rotY);
      const dirZ = Math.cos(rotY);

      if (
        this.isExcluded(x + dirX * halfLen, z + dirZ * halfLen) ||
        this.isExcluded(x - dirX * halfLen, z - dirZ * halfLen)
      ) {
        return false;
      }

      const frontH = this.terrain.getHeightAt(x + dirX * halfLen, z + dirZ * halfLen);
      const backH = this.terrain.getHeightAt(x - dirX * halfLen, z - dirZ * halfLen);

      // Ensure both ends remain cleanly submerged and the log rests flush without hovering
      if (waterY - frontH < 0.34 || waterY - backH < 0.34) return false;
      const slopeAlong = Math.abs(frontH - backH) / (halfLen * 2);
      if (slopeAlong > 0.36) return false;

      const pitchX = -Math.atan2(frontH - backH, halfLen * 2);
      const bedY = Math.min(s.height, 0.5 * (frontH + backH));
      const logY = bedY + 0.12 * radiusScale;
      // Ensure even the highest broken branch stub remains cleanly submerged
      if (logY + 0.48 * radiusScale > waterY - 0.14) return false;

      this.driftwoodRecords.push({
        x,
        y: logY,
        z,
        lengthScale,
        radiusScale,
        rotY,
        pitchX,
        rollZ: rng.range(-0.35, 0.35),
        tone: rng.next(),
      });
      return true;
    };

    // 1. Sunken logs swept along river bends and deep pools (roughly current-aligned)
    const riverTarget = Math.floor(maxCount * 0.54);
    for (let pass = 0; pass < 8 && this.driftwoodRecords.length < riverTarget; pass += 1) {
      for (let i = 0; i < river.length && this.driftwoodRecords.length < riverTarget; i += 1) {
        const node = river[i];
        if (node.t < 0.23 || node.t > 0.95) continue;
        if (!rng.chance(0.55)) continue;
        const perpX = -node.tz;
        const perpZ = node.tx;
        const side = rng.range(-0.75, 0.75) * node.halfWidth;
        const along = rng.range(-3.0, 3.0);
        const x = node.x + perpX * side + node.tx * along;
        const z = node.z + perpZ * side + node.tz * along;
        const flowYaw = Math.atan2(node.tx, node.tz) + rng.range(-0.48, 0.48);
        tryAddLog(x, z, flowYaw);
      }
    }

    // 2. Fallen ancient trunks settled on the lagoon floor & shelves
    const lakeAttempts = maxCount * 10;
    for (let k = 0; k < lakeAttempts && this.driftwoodRecords.length < maxCount; k += 1) {
      const ang = rng.range(0, Math.PI * 2);
      const rad = lake.radius * Math.sqrt(rng.range(0.04, 0.88));
      const x = lake.center.x + Math.cos(ang) * rad;
      const z = lake.center.y + Math.sin(ang) * rad;
      tryAddLog(x, z, rng.range(0, Math.PI * 2));
    }
  }

  private populateDriftwood(era: EraConfig): void {
    const wetBark =
      era.id === 'triassic'
        ? new THREE.Color('#4a3a29')
        : era.id === 'cretaceous'
          ? new THREE.Color('#3b3327')
          : new THREE.Color('#3d3226');
    const mossyWood =
      era.id === 'triassic'
        ? new THREE.Color('#5a5433')
        : new THREE.Color('#455135');

    for (let i = 0; i < this.driftwoodRecords.length; i += 1) {
      const d = this.driftwoodRecords[i];
      this.tempPos.set(d.x, d.y, d.z);
      this.tempEuler.set(d.pitchX, d.rotY, d.rollZ);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(d.radiusScale, d.radiusScale, d.lengthScale);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.driftwoodMesh.setMatrixAt(i, this.tempMat);

      this.tempColor
        .copy(wetBark)
        .lerp(mossyWood, d.tone * 0.42)
        .multiplyScalar(0.76 + d.tone * 0.36);
      this.driftwoodMesh.setColorAt(i, this.tempColor);
    }
    this.driftwoodMesh.instanceMatrix.needsUpdate = true;
    if (this.driftwoodMesh.instanceColor) {
      this.driftwoodMesh.instanceColor.needsUpdate = true;
    }
  }

  private generateFishSchools(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
    river: readonly RiverPathNode[],
    eraId: EraId,
  ): void {
    const waterY = this.terrain.waterLevel;

    // Era-specific swimming depth, speed, and habitat distribution:
    // - Triassic Ceratodus lungfish: deeper bottom-hugging near riverbed weeds
    // - Jurassic Lepidotes: classic mid-water schooling prey for pterosaurs
    // - Cretaceous Lepisosteus gar: sleek mid-to-deep river channel & boulder cruisers
    const profile =
      eraId === 'triassic'
        ? {
            lakeSchools: 7,
            depthMin: 0.66,
            depthMax: 0.84,
            minBedClearance: 0.24,
            speedMult: 0.78,
            scaleMin: 0.36,
            scaleMax: 0.58,
          }
        : eraId === 'cretaceous'
          ? {
              lakeSchools: 7,
              depthMin: 0.46,
              depthMax: 0.68,
              minBedClearance: 0.22,
              speedMult: 0.90,
              scaleMin: 0.36,
              scaleMax: 0.56,
            }
          : {
              lakeSchools: 8,
              depthMin: 0.32,
              depthMax: 0.54,
              minBedClearance: 0.20,
              speedMult: 1.05,
              scaleMin: 0.28,
              scaleMax: 0.48,
            };

    // 1. Lagoon & open deep basin schools
    for (let k = 0; k < 56 && this.fishSchools.length < profile.lakeSchools; k += 1) {
      const ang = (k / profile.lakeSchools) * Math.PI * 2 + rng.range(-0.42, 0.42);
      const rad = lake.radius * rng.range(0.16, 0.74);
      const cx = lake.center.x + Math.cos(ang) * rad;
      const cz = lake.center.y + Math.sin(ang) * rad;
      const depth = waterY - this.terrain.getHeightAt(cx, cz);
      if (depth < 1.2) continue;

      this.fishSchools.push({
        kind: 'lake',
        centerX: cx,
        centerZ: cz,
        radiusX: rng.range(5.4, 12.2),
        radiusZ: rng.range(4.6, 10.4),
        startIdx: 0,
        endIdx: 0,
        reachLength: 0,
        lateralAmp: 0,
        speed: rng.range(0.18, 0.30) * profile.speedMult,
        phase: rng.range(0, Math.PI * 2),
        depthFraction: rng.range(profile.depthMin, profile.depthMax),
        minBedClearance: profile.minBedClearance,
        clockwise: rng.chance(0.5) ? 1 : -1,
      });
    }

    // 2. Deep river channel patrolling schools distributed across the entire wide continuous river
    if (river.length >= 12) {
      const riverReaches: ReadonlyArray<[number, number]> =
        eraId === 'cretaceous'
          ? [
              [0.23, 0.38],
              [0.30, 0.42],
              [0.49, 0.66],
              [0.54, 0.69],
              [0.76, 0.91],
              [0.82, 0.96],
            ]
          : [
              [0.23, 0.39],
              [0.31, 0.43],
              [0.49, 0.67],
              [0.76, 0.91],
              [0.82, 0.96],
            ];

      for (let rIdx = 0; rIdx < riverReaches.length; rIdx += 1) {
        const [tStart, tEnd] = riverReaches[rIdx];
        let startIdx = -1;
        let endIdx = -1;
        for (let i = 0; i < river.length; i += 1) {
          if (startIdx < 0 && river[i].t >= tStart) {
            startIdx = i;
          }
          if (river[i].t <= tEnd) {
            endIdx = i;
          }
        }
        if (startIdx < 0 || endIdx <= startIdx + 2) continue;

        let arcLen = 0;
        let avgHalfW = 0;
        let depthSum = 0;
        const sampleCount = endIdx - startIdx + 1;
        for (let i = startIdx; i <= endIdx; i += 1) {
          const n = river[i];
          avgHalfW += n.halfWidth;
          depthSum += Math.max(0, waterY - this.terrain.getHeightAt(n.x, n.z));
          if (i > startIdx) {
            const prev = river[i - 1];
            arcLen += Math.hypot(n.x - prev.x, n.z - prev.z);
          }
        }
        avgHalfW /= sampleCount;
        const avgDepth = depthSum / sampleCount;
        if (avgDepth < 0.72 || arcLen < 8) continue;

        const targetLinearSpeed = rng.range(1.8, 2.9) * profile.speedMult;
        const angularSpeed = targetLinearSpeed / Math.max(6, arcLen * 0.5);
        const lateralAmp = Math.min(avgHalfW * 0.52, 11.5);

        this.fishSchools.push({
          kind: 'river',
          centerX: river[Math.floor((startIdx + endIdx) * 0.5)].x,
          centerZ: river[Math.floor((startIdx + endIdx) * 0.5)].z,
          radiusX: 0,
          radiusZ: 0,
          startIdx,
          endIdx,
          reachLength: arcLen,
          lateralAmp,
          speed: angularSpeed,
          phase: rng.range(0, Math.PI * 2),
          depthFraction: rng.range(profile.depthMin, profile.depthMax),
          minBedClearance: profile.minBedClearance,
          clockwise: rng.chance(0.5) ? 1 : -1,
        });
      }
    }

    if (this.fishSchools.length === 0) {
      this.fishSchools.push({
        kind: 'lake',
        centerX: lake.center.x,
        centerZ: lake.center.y,
        radiusX: 5,
        radiusZ: 4.5,
        startIdx: 0,
        endIdx: 0,
        reachLength: 0,
        lateralAmp: 0,
        speed: 0.28 * profile.speedMult,
        phase: 0,
        depthFraction: 0.5,
        minBedClearance: profile.minBedClearance,
        clockwise: 1,
      });
    }

    const maxFish = FISH_BUDGET.high;
    for (let i = 0; i < maxFish; i += 1) {
      this.fishRecords.push({
        schoolIndex: i % this.fishSchools.length,
        offsetAngle: rng.range(-0.38, 0.38),
        offsetRadius: rng.range(-1.55, 1.55),
        offsetY: rng.range(-0.22, 0.22),
        scale: rng.range(profile.scaleMin, profile.scaleMax),
        wobblePhase: rng.range(0, Math.PI * 2),
      });
    }
  }

  private colorFish(rng: SeededRandom, eraId: EraId): void {
    const primary =
      eraId === 'triassic'
        ? new THREE.Color('#77713f') // Ceratodus olive-bronze
        : eraId === 'cretaceous'
          ? new THREE.Color('#7c8f6e') // Lepisosteus silver-olive
          : new THREE.Color('#95bbc4'); // Lepidotes silvery-teal
    const secondary =
      eraId === 'triassic'
        ? new THREE.Color('#917c4b') // warm ochre-bronze
        : eraId === 'cretaceous'
          ? new THREE.Color('#9fb196') // gleaming pale gar silver
          : new THREE.Color('#669b93'); // sea-teal
    const accent =
      eraId === 'triassic'
        ? new THREE.Color('#5a643b') // deep mossy lungfish olive
        : eraId === 'cretaceous'
          ? new THREE.Color('#617655') // deep river olive
          : new THREE.Color('#b0c8cc'); // bright schooling silver

    for (let i = 0; i < this.fishRecords.length; i += 1) {
      const pick = rng.next();
      this.tempColor
        .copy(pick < 0.52 ? primary : pick < 0.82 ? secondary : accent)
        .multiplyScalar(rng.range(0.86, 1.14));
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

  private generateGodRays(
    rng: SeededRandom,
    lake: { center: THREE.Vector2; radius: number },
    river: readonly RiverPathNode[],
  ): void {
    const maxCount = GODRAY_BUDGET.high;
    const waterY = this.terrain.waterLevel;
    const limit = WORLD_HALF_SIZE - 10;

    const tryAddRay = (x: number, z: number): boolean => {
      if (this.godRayRecords.length >= maxCount) return false;
      if (Math.abs(x) > limit || Math.abs(z) > limit) return false;

      const depth = waterY - this.terrain.getHeightAt(x, z);
      if (depth < 2.2) return false;

      const depthLen = Math.min(Math.max(2.0, depth - 0.15), 15.5);
      this.godRayRecords.push({
        x,
        z,
        width: rng.range(2.2, 4.6),
        depthLen,
        rotY: rng.range(0, Math.PI * 2),
        phase: rng.range(0, Math.PI * 2),
        intensity: rng.range(0.68, 1.05),
      });
      return true;
    };

    // 1. Sunlit rays piercing the deep central lagoon
    const lakeTarget = Math.floor(maxCount * 0.58);
    for (let attempt = 0; attempt < 120 && this.godRayRecords.length < lakeTarget; attempt += 1) {
      const ang = rng.range(0, Math.PI * 2);
      const rad = lake.radius * Math.sqrt(rng.range(0.02, 0.86));
      tryAddRay(
        lake.center.x + Math.cos(ang) * rad,
        lake.center.y + Math.sin(ang) * rad,
      );
    }

    // 2. Sunlit shafts descending through the wide deep river channel
    for (let pass = 0; pass < 3 && this.godRayRecords.length < maxCount; pass += 1) {
      for (let i = 0; i < river.length && this.godRayRecords.length < maxCount; i += 2) {
        const node = river[i];
        if (node.t < 0.24 || node.t > 0.94) continue;
        if (!rng.chance(0.42)) continue;
        const perpX = -node.tz;
        const perpZ = node.tx;
        const side = rng.range(-0.68, 0.68) * node.halfWidth;
        tryAddRay(node.x + perpX * side, node.z + perpZ * side);
      }
    }
  }

  private populateGodRays(waterY: number): void {
    for (let i = 0; i < this.godRayRecords.length; i += 1) {
      const r = this.godRayRecords[i];
      this.tempPos.set(r.x, waterY - 0.04, r.z);
      this.tempEuler.set(0, r.rotY, 0);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(r.width, r.depthLen, r.width);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.godRayMesh.setMatrixAt(i, this.tempMat);
    }
    this.godRayMesh.instanceMatrix.needsUpdate = true;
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

function createUnderwaterKelpGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const sway: number[] = [];
  const indices: number[] = [];

  const frondCount = 7;
  const segs = 8;

  for (let f = 0; f < frondCount; f += 1) {
    const ang = (f / frondCount) * Math.PI * 2 + (f % 2) * 0.38;
    const dirX = Math.cos(ang);
    const dirZ = Math.sin(ang);
    const baseOffset = 0.035 + (f % 3) * 0.038;
    const height = 0.72 + ((f * 41) % 9) * 0.035; // ~0.72..1.00 unit height scaled per water depth
    const spread = 0.16 + (f % 3) * 0.085;
    const halfWidthBase = 0.029;

    const startIdx = positions.length / 3;
    for (let s = 0; s <= segs; s += 1) {
      const t = s / segs;
      const y = t * height;
      const arch = Math.pow(t, 1.35);
      const ribbonWave = Math.sin(t * Math.PI * 2.4 + f * 1.45) * 0.095 * t;
      const twist = t * 1.55 + f * 0.85;
      const twistCos = Math.cos(twist);
      const twistSin = Math.sin(twist);

      const out = baseOffset + arch * spread;
      const cx = dirX * out - dirZ * ribbonWave;
      const cz = dirZ * out + dirX * ribbonWave;

      // Slender organic aquatic blade tapering smoothly to a fine wispy tip
      const taper = Math.sin(Math.min(1, t * 0.94 + 0.06) * Math.PI);
      const w = Math.max(0.004, halfWidthBase * (0.28 + taper * 0.88) * (1 - t * 0.58));
      const perpX = -dirZ * twistCos + dirX * twistSin;
      const perpZ = dirX * twistCos + dirZ * twistSin;

      // Dark holdfast root transitioning to natural olive-emerald translucent tips
      const shade = 0.34 + t * 0.58;
      const tipLift = t > 0.72 ? 1.06 : 1.0;

      for (const side of [-1, 1]) {
        positions.push(cx + perpX * side * w, y, cz + perpZ * side * w);
        normals.push(dirX * 0.45, 0.89, dirZ * 0.45);
        colors.push(shade * 0.84 * tipLift, shade * 0.96 * tipLift, shade * 0.76);
        sway.push(Math.pow(t, 1.45));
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

function createKelpMaterial(): {
  material: THREE.MeshStandardMaterial;
  uniforms: {
    uKelpTime: { value: number };
    uCurrentBoost: { value: number };
  };
} {
  const uniforms = {
    uKelpTime: { value: 0 },
    uCurrentBoost: { value: 0.25 },
  };

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.72,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  material.customProgramCacheKey = () => 'waterfront-kelp-current-v1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uKelpTime = uniforms.uKelpTime;
    shader.uniforms.uCurrentBoost = uniforms.uCurrentBoost;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uKelpTime;
uniform float uCurrentBoost;
attribute float aSwayWeight;
attribute vec2 aFlowDir;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
if (aSwayWeight > 0.001) {
  vec2 wPos = position.xz;
  #ifdef USE_INSTANCING
    wPos = instanceMatrix[3].xz;
  #endif
  float flowMag = length(aFlowDir);
  vec2 flowUnit = flowMag > 0.001 ? (aFlowDir / flowMag) : vec2(0.7071, 0.7071);
  vec2 perpDir = vec2(-flowUnit.y, flowUnit.x);
  float wavePhase = dot(wPos, flowUnit) * 0.28 + wPos.x * 0.17 - wPos.y * 0.21;
  float primaryWave = sin(uKelpTime * 1.45 - wavePhase - position.y * 2.6);
  float crossWave = sin(uKelpTime * 2.15 + wPos.x * 0.43 + wPos.y * 0.37 - position.y * 3.5);
  float steadyBend = min(flowMag, 1.4) * (0.24 + uCurrentBoost * 0.14) * aSwayWeight;
  float alongOsc = primaryWave * (0.14 + min(flowMag, 1.2) * 0.09) * aSwayWeight;
  float crossOsc = crossWave * 0.10 * aSwayWeight;
  vec2 swayOffset = flowUnit * (steadyBend + alongOsc) + perpDir * crossOsc;
  transformed.x += swayOffset.x;
  transformed.z += swayOffset.y;
  transformed.y -= min(0.28, length(swayOffset) * 0.22);
}`,
      );
  };

  return { material, uniforms };
}

function createSubmergedBoulderGeometry(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 2);
  const pos = geo.getAttribute('position');

  for (let i = 0; i < pos.count; i += 1) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const rough =
      1 +
      Math.sin(x * 2.9 + z * 1.7) * 0.14 +
      Math.cos(y * 3.7 - x * 2.3) * 0.09 +
      Math.sin(z * 5.1 + y * 4.3) * 0.05;
    x *= rough;
    y *= rough;
    z *= rough;
    // Softly flatten underside so boulders rest firmly in riverbed silt
    if (y < -0.18) {
      y = -0.18 + (y + 0.18) * 0.52;
    }
    pos.setXYZ(i, x, y, z);
  }

  geo.computeVertexNormals();
  const norm = geo.getAttribute('normal');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) {
    const y = pos.getY(i);
    const ny = norm.getY(i);
    const ao = clamp01(0.46 + y * 0.34);
    const mossCap = clamp01((ny - 0.32) / 0.52) * clamp01((y + 0.15) * 1.2);
    // Wet river stone blending into algae/moss patina on upward-facing dome
    colors[i * 3] = ao * (0.86 - mossCap * 0.22);
    colors[i * 3 + 1] = ao * (0.86 + mossCap * 0.18);
    colors[i * 3 + 2] = ao * (0.82 - mossCap * 0.24);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeBoundingSphere();
  return geo;
}

function createSunkenDriftwoodGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const rings = 7;
  const sides = 8;
  const halfLen = 1.6;

  // Tapered weathered trunk along Z (-1.6 -> +1.6) with gentle natural bow
  for (let r = 0; r <= rings; r += 1) {
    const t = r / rings;
    const z = -halfLen + t * halfLen * 2;
    const radius = 0.23 * (1 - t * 0.36);
    const bendX = Math.sin(t * Math.PI) * 0.16;
    const bendY = Math.sin(t * Math.PI * 1.4) * 0.04;

    for (let s = 0; s < sides; s += 1) {
      const ang = (s / sides) * Math.PI * 2;
      const barkRidge = 1 + Math.sin(ang * 3 + t * 5.2) * 0.08 + Math.cos(ang * 5 - t * 3.1) * 0.04;
      const vx = bendX + Math.cos(ang) * radius * barkRidge;
      const vy = bendY + Math.sin(ang) * radius * barkRidge;
      positions.push(vx, vy, z);

      const upness = clamp01(Math.sin(ang) * 0.5 + 0.5);
      const shade = 0.44 + upness * 0.42;
      const moss = clamp01((Math.sin(ang) - 0.35) / 0.65);
      colors.push(
        shade * (1.0 - moss * 0.16),
        shade * (0.98 + moss * 0.18),
        shade * (0.92 - moss * 0.20),
      );
    }
  }

  for (let r = 0; r < rings; r += 1) {
    for (let s = 0; s < sides; s += 1) {
      const ns = (s + 1) % sides;
      const a = r * sides + s;
      const b = r * sides + ns;
      const c = (r + 1) * sides + s;
      const d = (r + 1) * sides + ns;
      indices.push(a, b, c, b, d, c);
    }
  }

  // Capped snapped ends (pale exposed waterlogged heartwood)
  const backCenter = positions.length / 3;
  positions.push(0, 0, -halfLen - 0.04);
  colors.push(0.76, 0.70, 0.58);
  for (let s = 0; s < sides; s += 1) {
    const ns = (s + 1) % sides;
    indices.push(backCenter, ns, s);
  }

  const frontRingStart = rings * sides;
  const frontCenter = positions.length / 3;
  positions.push(0, 0, halfLen + 0.03);
  colors.push(0.72, 0.66, 0.55);
  for (let s = 0; s < sides; s += 1) {
    const ns = (s + 1) % sides;
    indices.push(frontCenter, frontRingStart + s, frontRingStart + ns);
  }

  // Two short snapped branch stubs protruding naturally from the sunken trunk
  const addStub = (
    baseX: number,
    baseY: number,
    baseZ: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    len: number,
    rad: number,
  ) => {
    const stubSides = 5;
    const baseStart = positions.length / 3;
    const dLen = Math.hypot(dirX, dirY, dirZ) || 1;
    const ux = dirX / dLen;
    const uy = dirY / dLen;
    const uz = dirZ / dLen;

    // Orthonormal basis around branch axis
    const ax = Math.abs(uy) < 0.9 ? 0 : 1;
    const ay = Math.abs(uy) < 0.9 ? 1 : 0;
    const pxRaw = uy * 0 - uz * ay;
    const pyRaw = uz * ax - ux * 0;
    const pzRaw = ux * ay - uy * ax;
    const pLen = Math.hypot(pxRaw, pyRaw, pzRaw) || 1;
    const px = pxRaw / pLen;
    const py = pyRaw / pLen;
    const pz = pzRaw / pLen;
    const qx = uy * pz - uz * py;
    const qy = uz * px - ux * pz;
    const qz = ux * py - uy * px;

    for (let ring = 0; ring <= 1; ring += 1) {
      const rr = ring === 0 ? rad : rad * 0.55;
      const dist = ring * len;
      for (let s = 0; s < stubSides; s += 1) {
        const ang = (s / stubSides) * Math.PI * 2;
        const c = Math.cos(ang);
        const sn = Math.sin(ang);
        positions.push(
          baseX + ux * dist + (px * c + qx * sn) * rr,
          baseY + uy * dist + (py * c + qy * sn) * rr,
          baseZ + uz * dist + (pz * c + qz * sn) * rr,
        );
        const shade = ring === 0 ? 0.58 : 0.72;
        colors.push(shade, shade * 0.98, shade * 0.88);
      }
    }

    for (let s = 0; s < stubSides; s += 1) {
      const ns = (s + 1) % stubSides;
      const a = baseStart + s;
      const b = baseStart + ns;
      const c = baseStart + stubSides + s;
      const d = baseStart + stubSides + ns;
      indices.push(a, c, b, b, c, d);
    }
  };

  addStub(0.12, 0.08, -0.45, 0.78, 0.42, 0.45, 0.62, 0.085);
  addStub(-0.08, 0.11, 0.48, -0.72, 0.52, 0.46, 0.52, 0.072);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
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

function createFishGeometry(eraId: EraId): THREE.BufferGeometry {
  // Era-tuned fish facing +Z, tail extending to -Z:
  // - triassic: Ceratodus lungfish (heavy/stocky rounded body, diphycercal leaf tail, lobe fins)
  // - jurassic: Lepidotes (classic streamlined deep-bodied holostean, forked tail)
  // - cretaceous: Lepisosteus gar (elongated slender torpedo + narrow snout, rear dorsal fin)
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const rings: ReadonlyArray<[number, number, number]> =
    eraId === 'triassic'
      ? [
          [0.58, 0.045, 0.04],
          [0.38, 0.19, 0.21],
          [0.08, 0.22, 0.26],
          [-0.24, 0.16, 0.20],
          [-0.54, 0.07, 0.10],
        ]
      : eraId === 'cretaceous'
        ? [
            [1.06, 0.022, 0.018],
            [0.74, 0.048, 0.046],
            [0.44, 0.105, 0.125],
            [0.04, 0.12, 0.15],
            [-0.42, 0.092, 0.118],
            [-0.76, 0.038, 0.062],
          ]
        : [
            [0.65, 0.018, 0.018],
            [0.42, 0.135, 0.19],
            [0.12, 0.175, 0.25],
            [-0.22, 0.115, 0.175],
            [-0.52, 0.036, 0.072],
          ];

  const sides = 6;
  for (let r = 0; r < rings.length; r += 1) {
    const [z, rx, ry] = rings[r];
    for (let s = 0; s < sides; s += 1) {
      const ang = (s / sides) * Math.PI * 2;
      const x = Math.cos(ang) * rx;
      const y = Math.sin(ang) * ry;
      positions.push(x, y, z);
      // Darker dorsal back, brighter belly
      const belly = y < 0 ? 1.16 : 0.62;
      if (eraId === 'triassic') {
        colors.push(belly * 1.02, belly * 0.96, belly * 0.80);
      } else if (eraId === 'cretaceous') {
        colors.push(belly * 0.94, belly * 1.02, belly * 0.92);
      } else {
        colors.push(belly * 0.94, belly * 1.0, belly * 1.04);
      }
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

  // Material uses THREE.DoubleSide, so emit a single triangle winding per fin;
  // sharing vertices with a reversed duplicate winding would cancel computeVertexNormals() to (0,0,0),
  // causing NaN normals that poison HalfFloat UnrealBloomPass on High quality!
  const addFinTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    cr: number, cg: number, cb: number,
  ) => {
    const base = positions.length / 3;
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    colors.push(cr, cg, cb, cr, cg, cb, cr, cg, cb);
    indices.push(base, base + 1, base + 2);
  };

  if (eraId === 'triassic') {
    // Ceratodus lungfish: continuous paddle/leaf-shaped diphycercal tail & low dorsal ridge
    addFinTri(0, 0.08, -0.46, 0, 0.22, -0.78, 0, 0.0, -0.98, 0.78, 0.76, 0.56);
    addFinTri(0, -0.07, -0.46, 0, 0.0, -0.98, 0, -0.18, -0.76, 0.78, 0.76, 0.56);
    addFinTri(0, 0.08, -0.46, 0, 0.0, -0.98, 0, -0.07, -0.46, 0.74, 0.72, 0.54);
    // Low continuous dorsal fin ridge
    addFinTri(0, 0.22, 0.08, 0, 0.30, -0.22, 0, 0.14, -0.52, 0.70, 0.70, 0.50);
    // Paired fleshy lobe pectoral fins
    addFinTri(0.16, -0.06, 0.24, 0.38, -0.14, 0.04, 0.15, -0.10, 0.04, 0.78, 0.74, 0.54);
    addFinTri(-0.16, -0.06, 0.24, -0.38, -0.14, 0.04, -0.15, -0.10, 0.04, 0.78, 0.74, 0.54);
  } else if (eraId === 'cretaceous') {
    // Lepisosteus gar: rounded heterocercal caudal fin & far-rear dorsal/anal fins
    addFinTri(0, 0.04, -0.72, 0, 0.20, -1.04, 0, -0.02, -1.08, 0.72, 0.80, 0.70);
    addFinTri(0, -0.04, -0.72, 0, -0.02, -1.08, 0, -0.16, -0.98, 0.72, 0.80, 0.70);
    addFinTri(0, 0.04, -0.72, 0, -0.02, -1.08, 0, -0.04, -0.72, 0.70, 0.78, 0.68);
    // Posterior dorsal fin & opposing anal fin characteristic of gars
    addFinTri(0, 0.11, -0.38, 0, 0.26, -0.60, 0, 0.07, -0.68, 0.64, 0.74, 0.62);
    addFinTri(0, -0.10, -0.40, 0, -0.23, -0.60, 0, -0.06, -0.68, 0.72, 0.80, 0.70);
    // Slender pectoral fins
    addFinTri(0.10, -0.04, 0.28, 0.26, -0.10, 0.08, 0.09, -0.08, 0.10, 0.74, 0.82, 0.74);
    addFinTri(-0.10, -0.04, 0.28, -0.26, -0.10, 0.08, -0.09, -0.08, 0.10, 0.74, 0.82, 0.74);
  } else {
    // Jurassic Lepidotes: classic forked caudal fin & prominent dorsal fin
    addFinTri(0, 0.0, -0.50, 0, 0.25, -0.94, 0, 0.0, -0.74, 0.76, 0.84, 0.88);
    addFinTri(0, 0.0, -0.50, 0, 0.0, -0.74, 0, -0.23, -0.92, 0.76, 0.84, 0.88);
    addFinTri(0, 0.21, 0.16, 0, 0.40, -0.06, 0, 0.16, -0.24, 0.68, 0.78, 0.82);
    addFinTri(0.13, -0.06, 0.22, 0.28, -0.14, 0.04, 0.12, -0.10, 0.04, 0.78, 0.86, 0.90);
    addFinTri(-0.13, -0.06, 0.22, -0.28, -0.14, 0.04, -0.12, -0.10, 0.04, 0.78, 0.86, 0.90);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function createFishMaterial(
  timeUniform: { value: number },
  eraId: EraId,
): THREE.MeshStandardMaterial {
  const matProps =
    eraId === 'triassic'
      ? { roughness: 0.42, metalness: 0.14, freq: 7.4, amp: 0.16, startZ: 0.35, spanZ: 1.35 }
      : eraId === 'cretaceous'
        ? { roughness: 0.28, metalness: 0.28, freq: 8.4, amp: 0.15, startZ: 0.45, spanZ: 1.55 }
        : { roughness: 0.24, metalness: 0.34, freq: 9.8, amp: 0.14, startZ: 0.25, spanZ: 1.20 };

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: matProps.roughness,
    metalness: matProps.metalness,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => `waterfront-fish-swim-${eraId}-v2`;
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
float tailWeight = clamp((${matProps.startZ.toFixed(2)} - position.z) / ${matProps.spanZ.toFixed(2)}, 0.0, 1.0);
transformed.x += sin(uSwimTime * ${matProps.freq.toFixed(2)} + instPhase - position.z * 5.2) * ${matProps.amp.toFixed(2)} * tailWeight * tailWeight;`,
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

function createGodRayShaftGeometry(): THREE.BufferGeometry {
  // Two crossed vertical quads tapering gently wider as light scatters downward (y: 0 -> -1).
  // Explicit unit-length normals on every vertex guarantee Bloom/PBR safety.
  const topW = 0.52;
  const botW = 1.18;
  const positions = new Float32Array([
    // Plane A (facing +Z)
    -topW, 0.0, 0.0,
     topW, 0.0, 0.0,
    -botW, -1.0, 0.0,
     botW, -1.0, 0.0,
    // Plane B (facing +X, rotated 90 deg)
    0.0, 0.0, -topW,
    0.0, 0.0,  topW,
    0.0, -1.0, -botW,
    0.0, -1.0,  botW,
  ]);
  const normals = new Float32Array([
    0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,
    1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,
  ]);
  const uvs = new Float32Array([
    0, 1,  1, 1,  0, 0,  1, 0,
    0, 1,  1, 1,  0, 0,  1, 0,
  ]);
  const indices = [
    0, 2, 1,  1, 2, 3,
    4, 6, 5,  5, 6, 7,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function createGodRayMaterial(initialWaterLevel: number): {
  material: THREE.ShaderMaterial;
  uniforms: {
    uTime: { value: number };
    uWaterLevel: { value: number };
    uSunStrength: { value: number };
    uSunColor: { value: THREE.Color };
    uCameraPos: { value: THREE.Vector3 };
    uRefractTilt: { value: THREE.Vector2 };
  };
} {
  const uniforms = {
    uTime: { value: 0 },
    uWaterLevel: { value: initialWaterLevel },
    uSunStrength: { value: 0.85 },
    uSunColor: { value: new THREE.Color('#d8f4ea') },
    uCameraPos: { value: new THREE.Vector3() },
    uRefractTilt: { value: new THREE.Vector2(0.14, 0.08) },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    vertexShader: /* glsl */ `
      uniform float uWaterLevel;
      uniform vec2 uRefractTilt;
      attribute vec2 aRayParams;
      varying vec2 vUv;
      varying vec2 vParams;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vParams = aRayParams;
        vec4 localPos = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          vec4 worldPos = modelMatrix * instanceMatrix * localPos;
          float surfaceY = instanceMatrix[3].y;
        #else
          vec4 worldPos = modelMatrix * localPos;
          float surfaceY = uWaterLevel;
        #endif
        float depthBelowTop = max(0.0, surfaceY - worldPos.y);
        // Shift shaft top smoothly with seasonal water level offset & lean along refracted sun
        worldPos.y += (uWaterLevel - 0.04) - surfaceY;
        worldPos.xz += uRefractTilt * depthBelowTop;
        vWorldPos = worldPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uSunStrength;
      uniform vec3 uSunColor;
      uniform vec3 uCameraPos;
      varying vec2 vUv;
      varying vec2 vParams;
      varying vec3 vWorldPos;

      void main() {
        float phase = vParams.x;
        float instStrength = vParams.y;

        // Soft horizontal beam profile + surface entry taper + deep absorption falloff
        float horiz = pow(max(0.0, sin(vUv.x * 3.14159265)), 2.3);
        float topFade = smoothstep(1.0, 0.87, vUv.y);
        float depthFade = pow(clamp(vUv.y, 0.0, 1.0), 1.45);

        // Animated caustic streaks shimmering down the shaft
        float streak1 = sin(vUv.x * 13.0 + uTime * 1.1 + phase);
        float streak2 = sin(vUv.x * 23.0 - uTime * 0.85 + vUv.y * 5.0 + phase * 1.7);
        float shimmer = 0.68 + 0.32 * (streak1 * 0.6 + streak2 * 0.4);

        // Fade smoothly close to lens and deep into underwater fog
        float camDist = length(vWorldPos - uCameraPos);
        float nearFade = smoothstep(2.4, 7.5, camDist);
        float farFade = 1.0 - smoothstep(24.0, 56.0, camDist);

        float alpha = horiz * topFade * depthFade * shimmer * nearFade * farFade * uSunStrength * instStrength * 0.135;
        if (alpha < 0.002) discard;

        vec3 rayTint = mix(vec3(0.36, 0.86, 0.82), clamp(uSunColor, vec3(0.0), vec3(1.0)), 0.38);
        gl_FragColor = vec4(rayTint * alpha, alpha);
      }
    `,
  });

  return { material, uniforms };
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}
