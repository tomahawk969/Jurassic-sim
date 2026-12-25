import { ForestLight } from './forestLight';
import { createScree, surfaceSampler } from './scree';
import { createSurfaceTile, groundMaterial } from './surface';
import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  EraConfig,
  QualityLevel,
  QualityPresetConfig,
  TerrainBiomeZone,
  TerrainSample,
  WorldBounds,
} from '../data/types';

export const WORLD_SIZE = 500;
export const WORLD_HALF_SIZE = 250;
export const DEFAULT_WATER_LEVEL = 6.0;

const CHUNK_GRID_COUNT = 4;
const RIVER_SEGMENTS = 72;
const NORMAL_SAMPLE_STEP = 0.45;

const QUALITY_GRID_SIZE: Record<QualityLevel, number> = {
  low: 128,
  medium: 192,
  high: 256,
};

export interface RiverPathNode {
  readonly x: number;
  readonly z: number;
  readonly tx: number;
  readonly tz: number;
  readonly halfWidth: number;
  readonly bedDepth: number;
  readonly t: number;
}

export interface VolcanoInfo {
  readonly x: number;
  readonly z: number;
  readonly baseRadius: number;
  readonly rimRadius: number;
  readonly summitY: number;
  readonly calderaFloorY: number;
  readonly notchAngle: number;
}

interface RiverNode {
  x: number;
  z: number;
  tx: number;
  tz: number;
  halfWidth: number;
  bedDepth: number;
  t: number;
}

interface RiverProjection {
  distance: number;
  t: number;
  tx: number;
  tz: number;
  halfWidth: number;
  bedDepth: number;
}

/**
 * Deterministic 2D gradient noise with quintic interpolation for C2-continuous
 * terrain elevation and analytical finite-difference normals.
 */
class Noise2D {
  private readonly perm = new Uint8Array(512);

  private static readonly GRAD_X = [1, -1, 1, -1, 1, -1, 0, 0];
  private static readonly GRAD_Y = [1, 1, -1, -1, 0, 0, 1, -1];

  constructor(rng: SeededRandom) {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) {
      p[i] = i;
    }
    for (let i = 255; i > 0; i -= 1) {
      const j = rng.int(0, i);
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i += 1) {
      this.perm[i] = p[i & 255];
    }
  }

  sample(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;

    const X = xi & 255;
    const Y = yi & 255;

    const u = fade(xf);
    const v = fade(yf);

    const aa = this.perm[this.perm[X] + Y] & 7;
    const ab = this.perm[this.perm[X] + Y + 1] & 7;
    const ba = this.perm[this.perm[X + 1] + Y] & 7;
    const bb = this.perm[this.perm[X + 1] + Y + 1] & 7;

    const x1 = lerp(
      Noise2D.GRAD_X[aa] * xf + Noise2D.GRAD_Y[aa] * yf,
      Noise2D.GRAD_X[ba] * (xf - 1) + Noise2D.GRAD_Y[ba] * yf,
      u,
    );
    const x2 = lerp(
      Noise2D.GRAD_X[ab] * xf + Noise2D.GRAD_Y[ab] * (yf - 1),
      Noise2D.GRAD_X[bb] * (xf - 1) + Noise2D.GRAD_Y[bb] * (yf - 1),
      u,
    );

    return lerp(x1, x2, v);
  }

  fbm(x: number, y: number, octaves: number, lacunarity = 2.02, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;

    for (let i = 0; i < octaves; i += 1) {
      sum += this.sample(x * freq, y * freq) * amp;
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }

    return norm > 0 ? sum / norm : 0;
  }

  ridged(x: number, y: number, octaves: number, lacunarity = 2.1, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;

    for (let i = 0; i < octaves; i += 1) {
      const n = 1 - Math.abs(this.sample(x * freq, y * freq));
      sum += n * n * amp;
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }

    return norm > 0 ? sum / norm : 0;
  }
}

/**
 * Generates and manages the deterministic 500x500m Mesozoic valley terrain,
 * including surrounding hills, a volcano with caldera, a meandering river,
 * a central lake, era-driven soil palettes, and 4x4 chunked Three.js meshes
 * with seamless vertex normals.
 */
export class TerrainSystem {
  readonly group = new THREE.Group();
  readonly seed: string;
  readonly bounds: WorldBounds = {
    size: WORLD_SIZE,
    halfSize: WORLD_HALF_SIZE,
    minX: -WORLD_HALF_SIZE,
    maxX: WORLD_HALF_SIZE,
    minZ: -WORLD_HALF_SIZE,
    maxZ: WORLD_HALF_SIZE,
  };
  readonly waterLevel = DEFAULT_WATER_LEVEL;
  private waterLevelOffset = 0;

  private readonly baseNoise: Noise2D;
  private readonly ridgeNoise: Noise2D;
  private readonly detailNoise: Noise2D;
  private readonly moistureNoise: Noise2D;

  // Macro landform parameters derived strictly from `seed`.
  private readonly lakeX: number;
  private readonly lakeZ: number;
  private readonly lakeRadius: number;
  private readonly lakeMaxDepth: number;
  private readonly lakeLobePhase: number;
  private readonly lakeLobePhase2: number;

  private readonly volcanoX: number;
  private readonly volcanoZ: number;
  private readonly volcanoBaseRadius: number;
  private readonly volcanoRimRadius: number;
  private readonly volcanoConeAmplitude: number;
  private readonly volcanoCalderaDepth: number;
  private readonly volcanoNotchAngle: number;
  private readonly volcanoSummitPos: THREE.Vector3;

  private readonly riverNodes: RiverNode[] = [];
  private riverMinX = 0;
  private riverMaxX = 0;
  private riverMinZ = 0;
  private riverMaxZ = 0;

  private readonly spawnPoint: THREE.Vector3;

  private readonly detailTexture: THREE.DataTexture;
  readonly forestLight = new ForestLight();
  sampleSurface!: ReturnType<typeof surfaceSampler>;
  private readonly shoreline = { value: DEFAULT_WATER_LEVEL };
  private readonly material: THREE.MeshStandardMaterial;
  private scree?: ReturnType<typeof createScree>;
  private chunkMeshes: THREE.Mesh[] = [];
  private currentGridSize = 0;

  // Scratch vectors and resolved era soil palette to avoid per-vertex allocations.
  private readonly scratchColor = new THREE.Color();
  private readonly colorWaterbed: THREE.Color;
  private readonly colorShore: THREE.Color;
  private readonly colorValleyLow: THREE.Color;
  private readonly colorValleyDry: THREE.Color;
  private readonly colorHill: THREE.Color;
  private readonly colorRock: THREE.Color;
  private readonly colorVolcano: THREE.Color;
  private readonly colorCaldera: THREE.Color;

  constructor(seed: string, quality: QualityPresetConfig, era?: EraConfig) {
    this.seed = seed;
    this.group.name = era ? `Terrain_${era.id}` : 'JurassicTerrain';

    const palette = era?.soilPalette;
    this.colorWaterbed = palette ? new THREE.Color(palette.waterbed) : COLOR_WATERBED_SILT;
    this.colorShore = palette ? new THREE.Color(palette.shore) : COLOR_RIVER_SILT;
    this.colorValleyLow = palette ? new THREE.Color(palette.valleyLow) : COLOR_MOSS_LOAM;
    this.colorValleyDry = palette ? new THREE.Color(palette.valleyDry) : COLOR_WOODLAND_EARTH;
    this.colorHill = palette ? new THREE.Color(palette.hill) : COLOR_HILL_DEFAULT;
    this.colorRock = palette ? new THREE.Color(palette.rock) : COLOR_CLIFF_ROCK;
    this.colorVolcano = palette ? new THREE.Color(palette.volcano) : COLOR_VOLCANIC_BASALT;
    this.colorCaldera = palette ? new THREE.Color(palette.caldera) : COLOR_CALDERA_WARM;

    const rng = new SeededRandom(seed);
    this.baseNoise = new Noise2D(rng.fork('base'));
    this.ridgeNoise = new Noise2D(rng.fork('ridge'));
    this.detailNoise = new Noise2D(rng.fork('detail'));
    this.moistureNoise = new Noise2D(rng.fork('moisture'));

    // 1. Seeded central lake placement and basin parameters.
    const lakeRng = rng.fork('lake');
    this.lakeX = lakeRng.range(-22, 22);
    this.lakeZ = lakeRng.range(-22, 22);
    this.lakeRadius = lakeRng.range(45, 56);
    this.lakeMaxDepth = lakeRng.range(2.15, 2.85);
    this.lakeLobePhase = lakeRng.range(0, Math.PI * 2);
    this.lakeLobePhase2 = lakeRng.range(0, Math.PI * 2);

    // 2. Seeded volcano in one outer quadrant (148-172m from center).
    const volcanoRng = rng.fork('volcano');
    const volcanoAngle = volcanoRng.range(0, Math.PI * 2);
    const volcanoDist = volcanoRng.range(148, 172);
    this.volcanoX = Math.cos(volcanoAngle) * volcanoDist;
    this.volcanoZ = Math.sin(volcanoAngle) * volcanoDist;
    this.volcanoBaseRadius = volcanoRng.range(92, 106);
    this.volcanoRimRadius = volcanoRng.range(13.5, 16.5);
    const targetSummitHeight = volcanoRng.range(83, 89.5);
    this.volcanoCalderaDepth = volcanoRng.range(17, 22);
    this.volcanoNotchAngle = volcanoRng.range(0, Math.PI * 2);

    // Build meandering river before calibrating volcano summit & spawn point.
    this.buildRiverPath(rng.fork('river'), volcanoAngle);

    // Calibrate volcano cone amplitude so the rim consistently reaches 84-92m.
    const rimTestAngle = this.volcanoNotchAngle + Math.PI;
    const rimTestX = this.volcanoX + Math.cos(rimTestAngle) * this.volcanoRimRadius;
    const rimTestZ = this.volcanoZ + Math.sin(rimTestAngle) * this.volcanoRimRadius;
    const baseUnderRim = this.evaluateValleyAndHills(rimTestX, rimTestZ);
    const qRim = this.volcanoRimRadius / this.volcanoBaseRadius;
    const coneFactorAtRim = Math.pow(1 - qRim, 2.2) * (1 + 2.2 * qRim);
    const calderaAtRim =
      this.volcanoCalderaDepth *
      Math.exp(
        -(this.volcanoRimRadius * this.volcanoRimRadius) / (2 * (this.volcanoRimRadius * 0.66) ** 2),
      );
    const neededConeAtRim = Math.max(48, targetSummitHeight - baseUnderRim + calderaAtRim);
    this.volcanoConeAmplitude = neededConeAtRim / Math.max(0.5, coneFactorAtRim);

    // Compute exact summit/crater rim coordinate for sky plume and camera framing.
    this.volcanoSummitPos = this.computeVolcanoSummit();

    // Precompute guaranteed dry, gentle-slope scenic spawn point.
    this.spawnPoint = this.computeRecommendedSpawnPoint();

    // Create shared procedural surface detail texture and terrain material.
    this.detailTexture = createSurfaceTile(rng.fork('surface-detail'));
    this.material = groundMaterial(
      this.detailTexture,
      this.shoreline,
      this.forestLight,
      era?.atmosphere.humidity ?? 0.82,
    );
    this.applyQuality(quality);
  }

  /**
   * Pure deterministic terrain elevation at world (x, z) in meters.
   * Identical across all quality presets.
   */
  getHeightAt(x: number, z: number): number {
    let height = this.evaluateValleyAndHills(x, z);
    height += this.evaluateVolcanoOffset(x, z);

    // Carve lake basin smoothly around lake center.
    const lakeInfluence = this.evaluateLakeHeight(x, z, height);
    height = lakeInfluence;

    // Carve meandering river channel and natural banks into the valley.
    height = this.evaluateRiverHeight(x, z, height);

    return height;
  }

  /**
   * Analytical central-difference surface normal from `getHeightAt`.
   * Guarantees zero normal seams across chunk boundaries.
   */
  getNormalAt(x: number, z: number, target?: THREE.Vector3): THREE.Vector3 {
    const out = target ?? new THREE.Vector3();
    const hL = this.getHeightAt(x - NORMAL_SAMPLE_STEP, z);
    const hR = this.getHeightAt(x + NORMAL_SAMPLE_STEP, z);
    const hD = this.getHeightAt(x, z - NORMAL_SAMPLE_STEP);
    const hU = this.getHeightAt(x, z + NORMAL_SAMPLE_STEP);

    const dx = (hR - hL) / (2 * NORMAL_SAMPLE_STEP);
    const dz = (hU - hD) / (2 * NORMAL_SAMPLE_STEP);

    return out.set(-dx, 1, -dz).normalize();
  }

  /**
   * Sets the seasonal water level offset in meters relative to baseline `waterLevel`.
   */
  setWaterLevelOffset(offset: number): void {
    this.waterLevelOffset = Number.isFinite(offset) ? offset : 0;
    this.shoreline.value = this.getEffectiveWaterLevel();
  }

  /**
   * Returns the current effective water surface elevation in meters.
   */
  getEffectiveWaterLevel(): number {
    return this.waterLevel + this.waterLevelOffset;
  }

  /**
   * Returns submerged water depth in meters (>= 0; 0 on dry land).
   */
  getWaterDepthAt(x: number, z: number): number {
    const height = this.getHeightAt(x, z);
    return Math.max(0, this.getEffectiveWaterLevel() - height);
  }

  /**
   * Samples elevation, water depth, slope, moisture, and biome zone at (x, z).
   */
  sampleAt(x: number, z: number): TerrainSample {
    const height = this.getHeightAt(x, z);
    const normal = this.getNormalAt(x, z);
    const slope = Math.sqrt(Math.max(0, 1 - normal.y * normal.y));
    const effectiveWaterLevel = this.getEffectiveWaterLevel();
    const waterDepth = Math.max(0, effectiveWaterLevel - height);
    const moisture = this.evaluateMoisture(x, z, height, waterDepth, slope, effectiveWaterLevel);
    const biomeZone = this.classifyBiomeZone(x, z, height, waterDepth, effectiveWaterLevel);

    return {
      height,
      waterLevel: effectiveWaterLevel,
      waterDepth,
      slope,
      moisture,
      biomeZone,
    };
  }

  /**
   * Returns the world-space position of the volcano summit / crater mouth.
   */
  getVolcanoSummit(): THREE.Vector3 {
    return this.volcanoSummitPos.clone();
  }

  /**
   * Returns read-only geometric parameters of the volcano cone and caldera.
   */
  getVolcanoInfo(): VolcanoInfo {
    return {
      x: this.volcanoX,
      z: this.volcanoZ,
      baseRadius: this.volcanoBaseRadius,
      rimRadius: this.volcanoRimRadius,
      summitY: this.volcanoSummitPos.y,
      calderaFloorY: this.getHeightAt(this.volcanoX, this.volcanoZ),
      notchAngle: this.volcanoNotchAngle,
    };
  }

  /**
   * Returns the ordered highland-to-lake river centerline nodes.
   */
  getRiverPath(): readonly RiverPathNode[] {
    return this.riverNodes;
  }

  /**
   * Returns the resolved linear RGB terrain soil palette colors for this era.
   */
  getSoilPalette(): {
    waterbed: THREE.Color;
    shore: THREE.Color;
    valleyLow: THREE.Color;
    valleyDry: THREE.Color;
    hill: THREE.Color;
    rock: THREE.Color;
    volcano: THREE.Color;
    caldera: THREE.Color;
  } {
    return {
      waterbed: this.colorWaterbed,
      shore: this.colorShore,
      valleyLow: this.colorValleyLow,
      valleyDry: this.colorValleyDry,
      hill: this.colorHill,
      rock: this.colorRock,
      volcano: this.colorVolcano,
      caldera: this.colorCaldera,
    };
  }

  /**
   * Returns the central lake center and nominal radius in meters.
   */
  getLakeInfo(): { center: THREE.Vector2; radius: number } {
    return {
      center: new THREE.Vector2(this.lakeX, this.lakeZ),
      radius: this.lakeRadius,
    };
  }

  /**
   * Returns slow natural water flow velocity in world XZ (m/s):
   * non-zero along the river channel toward the lake, gentle drift inside the lake.
   */
  getRiverFlowAt(x: number, z: number, target?: THREE.Vector2): THREE.Vector2 {
    const out = target ?? new THREE.Vector2();
    const height = this.getHeightAt(x, z);

    // Dry land above subtle shoreline margin has no water flow.
    if (height > this.getEffectiveWaterLevel() + 0.35) {
      return out.set(0, 0);
    }

    const river = this.projectOntoRiver(x, z);
    if (river !== null && river.t > 0.06) {
      const channelReach = river.halfWidth * 1.45;
      if (river.distance < channelReach) {
        const bankFade = 1 - smoothstep(river.halfWidth * 0.65, channelReach, river.distance);
        const mouthFade = 1 - smoothstep(0.86, 1.0, river.t) * 0.72;
        const speed = 1.15 * bankFade * mouthFade;
        return out.set(river.tx * speed, river.tz * speed);
      }
    }

    const dx = x - this.lakeX;
    const dz = z - this.lakeZ;
    const dist = Math.hypot(dx, dz);
    if (dist < this.lakeRadius * 1.18) {
      const edgeFade = 1 - smoothstep(this.lakeRadius * 0.65, this.lakeRadius * 1.18, dist);
      // Gentle clockwise lake circulation plus slight outward diffusion.
      const inv = dist > 0.5 ? 1 / dist : 0;
      const swirlX = -dz * inv;
      const swirlZ = dx * inv;
      const speed = 0.16 * edgeFade;
      return out.set(swirlX * speed + 0.03 * edgeFade, swirlZ * speed + 0.02 * edgeFade);
    }

    return out.set(0, 0);
  }

  /**
   * Returns a guaranteed dry, gentle-slope scenic overlook facing the lake,
   * river valley, and volcano.
   */
  getRecommendedSpawnPoint(): THREE.Vector3 {
    return this.spawnPoint.clone();
  }

  /**
   * Updates terrain mesh vertex density when quality preset changes.
   * Cleanly disposes previous chunk geometries before rebuilding.
   */
  applyQuality(quality: QualityPresetConfig): void {
    const targetGridSize = QUALITY_GRID_SIZE[quality.level];
    if (targetGridSize === this.currentGridSize && this.chunkMeshes.length > 0) {
      return;
    }

    this.disposeChunkMeshes();
    this.currentGridSize = targetGridSize;
    this.buildChunkMeshes(targetGridSize);
    this.sampleSurface = surfaceSampler(this.chunkMeshes, targetGridSize, WORLD_SIZE);
    this.scree = createScree(
      this.seed,
      this.sampleSurface,
      WORLD_SIZE,
      this.waterLevel,
      this.colorRock,
      quality.level === 'high' ? 1600 : quality.level === 'medium' ? 950 : 400,
    );
    this.group.add(this.scree);
  }

  /**
   * Releases all chunk geometries, material, and procedural detail texture.
   */
  dispose(): void {
    this.disposeChunkMeshes();
    this.material.dispose();
    this.detailTexture.dispose();
    this.forestLight.contact.dispose();
  }

  private buildRiverPath(rng: SeededRandom, volcanoAngle: number): void {
    // Place river headwaters in the highlands opposite/beside the volcano.
    const riverAngle = volcanoAngle + rng.range(1.75, 2.95);
    const sourceDist = rng.range(212, 232);
    const startX = Math.cos(riverAngle) * sourceDist;
    const startZ = Math.sin(riverAngle) * sourceDist;
    const endX = this.lakeX;
    const endZ = this.lakeZ;

    const dirX = endX - startX;
    const dirZ = endZ - startZ;
    const totalLen = Math.hypot(dirX, dirZ) || 1;
    const perpX = -dirZ / totalLen;
    const perpZ = dirX / totalLen;

    const phase1 = rng.range(0, Math.PI * 2);
    const phase2 = rng.range(0, Math.PI * 2);
    const amp1 = rng.range(18, 28);
    const amp2 = rng.range(7, 13);
    const baseHalfWidth = rng.range(6.2, 8.2);
    const baseDepth = rng.range(1.55, 2.25);

    const rawPoints: Array<{ x: number; z: number; t: number }> = [];
    for (let i = 0; i <= RIVER_SEGMENTS; i += 1) {
      const t = i / RIVER_SEGMENTS;
      const envelope = Math.sin(t * Math.PI);
      const meander =
        (Math.sin(t * Math.PI * 2.4 + phase1) * amp1 + Math.sin(t * Math.PI * 4.7 + phase2) * amp2) *
        envelope;

      const px = startX + dirX * t + perpX * meander;
      const pz = startZ + dirZ * t + perpZ * meander;
      rawPoints.push({ x: px, z: pz, t });
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    this.riverNodes.length = 0;
    for (let i = 0; i < rawPoints.length; i += 1) {
      const curr = rawPoints[i];
      const prev = rawPoints[Math.max(0, i - 1)];
      const next = rawPoints[Math.min(rawPoints.length - 1, i + 1)];

      const txRaw = next.x - prev.x;
      const tzRaw = next.z - prev.z;
      const tLen = Math.hypot(txRaw, tzRaw) || 1;

      const widthScale = 0.72 + 0.42 * smoothstep(0.05, 0.92, curr.t);
      const halfWidth = baseHalfWidth * widthScale;
      const bedDepth = baseDepth * (0.85 + 0.25 * smoothstep(0.1, 0.9, curr.t));

      this.riverNodes.push({
        x: curr.x,
        z: curr.z,
        tx: txRaw / tLen,
        tz: tzRaw / tLen,
        halfWidth,
        bedDepth,
        t: curr.t,
      });

      if (curr.x < minX) minX = curr.x;
      if (curr.x > maxX) maxX = curr.x;
      if (curr.z < minZ) minZ = curr.z;
      if (curr.z > maxZ) maxZ = curr.z;
    }

    const pad = 28;
    this.riverMinX = minX - pad;
    this.riverMaxX = maxX + pad;
    this.riverMinZ = minZ - pad;
    this.riverMaxZ = maxZ + pad;
  }

  private evaluateValleyAndHills(x: number, z: number): number {
    // Low-frequency domain warp keeps rim ridges organic rather than circular.
    const warpX = this.baseNoise.fbm(x * 0.0065 + 11.3, z * 0.0065 - 4.7, 2) * 18;
    const warpZ = this.baseNoise.fbm(x * 0.0065 - 7.1, z * 0.0065 + 15.9, 2) * 18;

    const rx = (x + warpX) * 0.97;
    const rz = (z + warpZ) * 1.03;
    const radialDist = Math.hypot(rx, rz);

    // Gentle rolling valley floor (dry ~8-15m).
    const valleyRolls = this.baseNoise.fbm(x * 0.011, z * 0.011, 4) * 3.8;
    const valleyDetail = this.detailNoise.fbm(x * 0.036, z * 0.036, 3) * 0.9;
    const valleyFloor = 10.6 + valleyRolls + valleyDetail;

    // Surrounding hills rising smoothly around the outer valley rim (28-55m).
    const rimMask = smoothstep(126, 232, radialDist);
    const outerFloorBoost = smoothstep(208, 250, radialDist) * 7.0;
    const ridgeSignal = this.ridgeNoise.ridged(x * 0.0085 + 3.2, z * 0.0085 - 2.1, 4);
    const hillMass = 13.5 + ridgeSignal * 22.0 + Math.max(0, valleyRolls) * 0.9;

    return valleyFloor + rimMask * hillMass + outerFloorBoost;
  }

  private evaluateVolcanoOffset(x: number, z: number): number {
    const dx = x - this.volcanoX;
    const dz = z - this.volcanoZ;
    const r = Math.hypot(dx, dz);
    if (r >= this.volcanoBaseRadius) {
      return 0;
    }

    const q = r / this.volcanoBaseRadius;
    const coneProfile = Math.pow(1 - q, 2.2) * (1 + 2.2 * q);

    // Radial basalt ribs & erosion gullies along the volcano flanks.
    const angle = Math.atan2(dz, dx);
    const flankMask = smoothstep(this.volcanoRimRadius * 0.8, this.volcanoRimRadius * 2.1, r) * (1 - q);
    const radialRibs =
      (Math.sin(angle * 7 + this.volcanoNotchAngle) * 0.5 +
        this.ridgeNoise.ridged(Math.cos(angle) * 2.4 + q * 3.2, Math.sin(angle) * 2.4 + q * 3.2, 3) -
        0.45) *
      4.2 *
      flankMask;

    // Smooth Gaussian caldera crater depression at the summit.
    const sigma = this.volcanoRimRadius * 0.66;
    const caldera = this.volcanoCalderaDepth * Math.exp(-(r * r) / (2 * sigma * sigma));

    // Slight weathered notch on one side of the crater rim.
    const notchDiff = Math.cos(angle - this.volcanoNotchAngle);
    const rimBand = Math.exp(-Math.pow((r - this.volcanoRimRadius) / 5.5, 2));
    const rimNotch = Math.max(0, notchDiff) * rimBand * 3.2;

    return Math.max(0, this.volcanoConeAmplitude * coneProfile + radialRibs - caldera - rimNotch);
  }

  private evaluateLakeHeight(x: number, z: number, currentHeight: number): number {
    const dx = x - this.lakeX;
    const dz = z - this.lakeZ;
    const rawDist = Math.hypot(dx, dz);
    const influenceRadius = this.lakeRadius * 1.48;
    if (rawDist >= influenceRadius) {
      return currentHeight;
    }

    const angle = Math.atan2(dz, dx);
    const shorePerturb =
      Math.sin(angle * 3 + this.lakeLobePhase) * 3.8 +
      Math.sin(angle * 5 + this.lakeLobePhase2) * 2.1 +
      this.detailNoise.sample(x * 0.035, z * 0.035) * 3.0;
    const effectiveRadius = Math.max(24, this.lakeRadius + shorePerturb);

    const outerRadius = effectiveRadius * 1.44;
    if (rawDist >= outerRadius) {
      return currentHeight;
    }

    const microBed = this.detailNoise.sample(x * 0.06, z * 0.06) * 0.25;
    const bedDepth = this.lakeMaxDepth * (1 - smoothstep(0, effectiveRadius * 0.92, rawDist) * 0.62);
    const targetBedHeight = this.waterLevel - bedDepth + microBed;

    // Smooth blend from deep lake center through shoreline up to valley terrain.
    const carveWeight = 1 - smoothstep(effectiveRadius * 0.62, outerRadius, rawDist);
    const shoreRise = smoothstep(effectiveRadius * 0.72, effectiveRadius * 1.06, rawDist);
    const shapedLakeHeight = lerp(targetBedHeight, this.waterLevel + 0.35, shoreRise);

    if (carveWeight <= 0) {
      return currentHeight;
    }

    const blended = lerp(currentHeight, shapedLakeHeight, carveWeight);
    return Math.min(currentHeight, blended);
  }

  private projectOntoRiver(x: number, z: number): RiverProjection | null {
    if (x < this.riverMinX || x > this.riverMaxX || z < this.riverMinZ || z > this.riverMaxZ) {
      return null;
    }

    let bestDistSq = Infinity;
    let bestT = 0;
    let bestTx = 0;
    let bestTz = 0;
    let bestHalfWidth = 7;
    let bestBedDepth = 1.8;

    for (let i = 0; i < this.riverNodes.length - 1; i += 1) {
      const a = this.riverNodes[i];
      const b = this.riverNodes[i + 1];

      const segX = b.x - a.x;
      const segZ = b.z - a.z;
      const segLenSq = segX * segX + segZ * segZ;
      const proj = segLenSq > 1e-6 ? clamp01(((x - a.x) * segX + (z - a.z) * segZ) / segLenSq) : 0;

      const cx = a.x + segX * proj;
      const cz = a.z + segZ * proj;
      const dx = x - cx;
      const dz = z - cz;
      const distSq = dx * dx + dz * dz;

      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestT = lerp(a.t, b.t, proj);
        const tx = lerp(a.tx, b.tx, proj);
        const tz = lerp(a.tz, b.tz, proj);
        const tLen = Math.hypot(tx, tz) || 1;
        bestTx = tx / tLen;
        bestTz = tz / tLen;
        bestHalfWidth = lerp(a.halfWidth, b.halfWidth, proj);
        bestBedDepth = lerp(a.bedDepth, b.bedDepth, proj);
      }
    }

    return {
      distance: Math.sqrt(bestDistSq),
      t: bestT,
      tx: bestTx,
      tz: bestTz,
      halfWidth: bestHalfWidth,
      bedDepth: bestBedDepth,
    };
  }

  private evaluateRiverHeight(x: number, z: number, currentHeight: number): number {
    const proj = this.projectOntoRiver(x, z);
    if (proj === null) {
      return currentHeight;
    }

    // Subtle organic edge wobble on river banks.
    const bankNoise = this.detailNoise.sample(x * 0.075, z * 0.075) * 1.35;
    const channelHalfWidth = Math.max(4.5, proj.halfWidth + bankNoise);
    const bankOuterWidth = channelHalfWidth * 2.35;

    if (proj.distance >= bankOuterWidth) {
      return currentHeight;
    }

    // In upper highland headwaters (t < 0.22), ramp the carved gorge up into the slopes.
    const headwaterRamp = 1 - smoothstep(0.0, 0.22, proj.t);
    const mainRiverBed = this.waterLevel - proj.bedDepth;
    const headwaterHeight = mainRiverBed + headwaterRamp * 19.5;

    // Cross-section: flat-bottomed channel transitioning smoothly to sloping banks.
    const crossT = smoothstep(channelHalfWidth * 0.55, channelHalfWidth * 1.15, proj.distance);
    const channelTarget = lerp(headwaterHeight, this.waterLevel + 0.55, crossT);

    const carveWeight = 1 - smoothstep(channelHalfWidth * 0.85, bankOuterWidth, proj.distance);
    const endFade = smoothstep(0.0, 0.06, proj.t);
    const weight = carveWeight * endFade;

    if (weight <= 0) {
      return currentHeight;
    }

    const carved = lerp(currentHeight, channelTarget, weight);
    return Math.min(currentHeight, carved);
  }

  private evaluateMoisture(
    x: number,
    z: number,
    height: number,
    waterDepth: number,
    slope: number,
    waterLevel = this.waterLevel,
  ): number {
    if (waterDepth > 0) {
      return 1;
    }

    const heightAboveWater = Math.max(0, height - waterLevel);
    const elevationDryness = smoothstep(0.5, 36.0, heightAboveWater) * 0.52;
    const slopeDryness = smoothstep(0.22, 0.72, slope) * 0.22;

    let riverHumidity = 0;
    const river = this.projectOntoRiver(x, z);
    if (river !== null && river.t > 0.14) {
      riverHumidity = (1 - smoothstep(river.halfWidth, river.halfWidth * 3.6, river.distance)) * 0.28;
    }

    const lakeDist = Math.hypot(x - this.lakeX, z - this.lakeZ);
    const lakeHumidity = (1 - smoothstep(this.lakeRadius, this.lakeRadius + 32, lakeDist)) * 0.28;

    const patch = this.moistureNoise.fbm(x * 0.018, z * 0.018, 3) * 0.12;
    return clamp01(0.76 - elevationDryness - slopeDryness + riverHumidity + lakeHumidity + patch);
  }

  private classifyBiomeZone(
    x: number,
    z: number,
    height: number,
    waterDepth: number,
    waterLevel = this.waterLevel,
  ): TerrainBiomeZone {
    if (waterDepth > 0.02) {
      return 'waterbed';
    }
    if (height < waterLevel + 1.65) {
      return 'shore';
    }

    const volcanoDist = Math.hypot(x - this.volcanoX, z - this.volcanoZ);
    if (volcanoDist < this.volcanoBaseRadius * 0.82 && height > 20) {
      return 'volcano';
    }
    if (height >= 22) {
      return 'hill';
    }
    return 'valley';
  }

  private computeVolcanoSummit(): THREE.Vector3 {
    // Sample around the crater rim to find the highest point for reference,
    // and return the center caldera mouth at rim height so steam rises cleanly.
    let highestRimY = this.getHeightAt(this.volcanoX, this.volcanoZ);
    for (let i = 0; i < 16; i += 1) {
      const angle = (i / 16) * Math.PI * 2;
      const sx = this.volcanoX + Math.cos(angle) * this.volcanoRimRadius;
      const sz = this.volcanoZ + Math.sin(angle) * this.volcanoRimRadius;
      const sy = this.getHeightAt(sx, sz);
      if (sy > highestRimY) {
        highestRimY = sy;
      }
    }
    return new THREE.Vector3(this.volcanoX, highestRimY, this.volcanoZ);
  }

  private computeRecommendedSpawnPoint(): THREE.Vector3 {
    const toVolcanoAngle = Math.atan2(this.volcanoZ - this.lakeZ, this.volcanoX - this.lakeX);
    const overlookBaseAngle = toVolcanoAngle + Math.PI;

    let bestScore = -Infinity;
    let bestX = 0;
    let bestY = this.waterLevel + 4;
    let bestZ = 0;

    // Pass 1: strict scenic dry overlook search across an arc facing lake + volcano.
    for (let ring = 0; ring <= 8; ring += 1) {
      const dist = this.lakeRadius + 28 + ring * 6;
      for (let step = -8; step <= 8; step += 1) {
        const angle = overlookBaseAngle + step * 0.11;
        const cx = this.lakeX + Math.cos(angle) * dist;
        const cz = this.lakeZ + Math.sin(angle) * dist;

        if (Math.abs(cx) > 200 || Math.abs(cz) > 200) {
          continue;
        }

        const sample = this.sampleAt(cx, cz);
        if (sample.waterDepth > 0 || sample.height < this.waterLevel + 2.4 || sample.slope > 0.28) {
          continue;
        }

        // Verify immediate surroundings (3.5m radius) are also dry and safe to walk.
        if (!this.isNeighborhoodDry(cx, cz, 3.5, this.waterLevel + 1.1)) {
          continue;
        }

        const elevationScore = 1 - Math.abs(sample.height - (this.waterLevel + 6.5)) / 18;
        const angleScore = 1 - Math.abs(step) / 9;
        const flatnessScore = 1 - sample.slope / 0.28;
        const score = elevationScore * 1.4 + angleScore * 1.2 + flatnessScore * 0.9;

        if (score > bestScore) {
          bestScore = score;
          bestX = cx;
          bestY = sample.height;
          bestZ = cz;
        }
      }
    }

    if (bestScore > -Infinity) {
      return new THREE.Vector3(bestX, bestY, bestZ);
    }

    // Fallback: broad radial sweep guaranteeing a dry, walkable spot.
    for (let r = this.lakeRadius + 18; r <= 190; r += 8) {
      for (let i = 0; i < 24; i += 1) {
        const angle = overlookBaseAngle + (i / 24) * Math.PI * 2;
        const cx = this.lakeX + Math.cos(angle) * r;
        const cz = this.lakeZ + Math.sin(angle) * r;
        if (Math.abs(cx) > 210 || Math.abs(cz) > 210) {
          continue;
        }
        const sample = this.sampleAt(cx, cz);
        if (sample.waterDepth === 0 && sample.height >= this.waterLevel + 1.0 && sample.slope <= 0.45) {
          return new THREE.Vector3(cx, sample.height, cz);
        }
      }
    }

    return new THREE.Vector3(0, Math.max(this.waterLevel + 2, this.getHeightAt(0, 0)), 0);
  }

  private isNeighborhoodDry(x: number, z: number, radius: number, minHeight: number): boolean {
    const offsets = [
      [radius, 0],
      [-radius, 0],
      [0, radius],
      [0, -radius],
    ];
    for (let i = 0; i < offsets.length; i += 1) {
      const h = this.getHeightAt(x + offsets[i][0], z + offsets[i][1]);
      if (h < minHeight) {
        return false;
      }
    }
    return true;
  }

  private buildChunkMeshes(totalGridSize: number): void {
    const cellsPerChunk = totalGridSize / CHUNK_GRID_COUNT;
    const vertsPerSide = cellsPerChunk + 1;
    const chunkWorldSize = WORLD_SIZE / CHUNK_GRID_COUNT;
    const cellWorldSize = WORLD_SIZE / totalGridSize;

    // Prebuild shared index buffer template since every chunk has identical topology.
    const indexCount = cellsPerChunk * cellsPerChunk * 6;
    const sharedIndices = new Uint32Array(indexCount);
    let ptr = 0;
    for (let gz = 0; gz < cellsPerChunk; gz += 1) {
      for (let gx = 0; gx < cellsPerChunk; gx += 1) {
        const a = gz * vertsPerSide + gx;
        const b = a + 1;
        const c = a + vertsPerSide;
        const d = c + 1;

        sharedIndices[ptr++] = a;
        sharedIndices[ptr++] = c;
        sharedIndices[ptr++] = b;
        sharedIndices[ptr++] = b;
        sharedIndices[ptr++] = c;
        sharedIndices[ptr++] = d;
      }
    }
    const sharedIndexAttr = new THREE.BufferAttribute(sharedIndices, 1);

    const normalVec = new THREE.Vector3();

    for (let cz = 0; cz < CHUNK_GRID_COUNT; cz += 1) {
      for (let cx = 0; cx < CHUNK_GRID_COUNT; cx += 1) {
        const startX = -WORLD_HALF_SIZE + cx * chunkWorldSize;
        const startZ = -WORLD_HALF_SIZE + cz * chunkWorldSize;

        const vertexCount = vertsPerSide * vertsPerSide;
        const positions = new Float32Array(vertexCount * 3);
        const normals = new Float32Array(vertexCount * 3);
        const colors = new Float32Array(vertexCount * 3);
        const damp = new Float32Array(vertexCount);
        const uvs = new Float32Array(vertexCount * 2);

        let vIdx = 0;
        let uvIdx = 0;

        for (let gz = 0; gz < vertsPerSide; gz += 1) {
          const wz = startZ + gz * cellWorldSize;
          for (let gx = 0; gx < vertsPerSide; gx += 1) {
            const wx = startX + gx * cellWorldSize;
            const wy = this.getHeightAt(wx, wz);

            this.getNormalAt(wx, wz, normalVec);
            const slope = Math.sqrt(Math.max(0, 1 - normalVec.y * normalVec.y));
            const waterDepth = Math.max(0, this.waterLevel - wy);
            const moisture = this.evaluateMoisture(wx, wz, wy, waterDepth, slope);

            this.computeVertexColor(wx, wz, wy, slope, waterDepth, moisture, this.scratchColor);

            positions[vIdx] = wx;
            positions[vIdx + 1] = wy;
            positions[vIdx + 2] = wz;

            normals[vIdx] = normalVec.x;
            normals[vIdx + 1] = normalVec.y;
            normals[vIdx + 2] = normalVec.z;

            damp[vIdx / 3] = moisture;
            colors[vIdx] = this.scratchColor.r;
            colors[vIdx + 1] = this.scratchColor.g;
            colors[vIdx + 2] = this.scratchColor.b;

            uvs[uvIdx] = (wx + WORLD_HALF_SIZE) / WORLD_SIZE;
            uvs[uvIdx + 1] = (wz + WORLD_HALF_SIZE) / WORLD_SIZE;

            vIdx += 3;
            uvIdx += 2;
          }
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geometry.setAttribute('aDamp', new THREE.BufferAttribute(damp, 1));
        geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        geometry.setIndex(sharedIndexAttr);
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();

        const mesh = new THREE.Mesh(geometry, this.material);
        mesh.name = `TerrainChunk_${cx}_${cz}`;
        mesh.frustumCulled = true;
        mesh.castShadow = false;
        mesh.receiveShadow = true;

        this.group.add(mesh);
        this.chunkMeshes.push(mesh);
      }
    }
  }

  private computeVertexColor(
    x: number,
    z: number,
    height: number,
    slope: number,
    waterDepth: number,
    moisture: number,
    out: THREE.Color,
  ): void {
    // Era-driven terrain color palette (no grass/flowers baked into terrain vertices:
    // silt, valley loam/red soil, upland hills, weathered rock, and volcanic basalt/caldera).
    const mottle = this.detailNoise.fbm(x * 0.045, z * 0.045, 2) * 0.08;

    // Base valley earth: blend between drier upland soil and moister lowland soil.
    const loamFactor = clamp01((moisture - 0.35) / 0.5 + mottle);
    let r = lerp(this.colorValleyDry.r, this.colorValleyLow.r, loamFactor);
    let g = lerp(this.colorValleyDry.g, this.colorValleyLow.g, loamFactor);
    let b = lerp(this.colorValleyDry.b, this.colorValleyLow.b, loamFactor);

    // Mid-to-upper valley hill tint (e.g., Triassic red sandstone uplands).
    const hillFactor = smoothstep(13.5, 29.0, height + mottle * 14.0) * 0.78;
    r = lerp(r, this.colorHill.r, hillFactor);
    g = lerp(g, this.colorHill.g, hillFactor);
    b = lerp(b, this.colorHill.b, hillFactor);

    // Shoreline & river silt/sand near water level.
    const shoreBand = 1 - smoothstep(0.15, 1.85, Math.abs(height - (this.waterLevel + 0.35)));
    const siltBlend = clamp01(shoreBand * (1 - smoothstep(0.32, 0.58, slope)));
    r = lerp(r, this.colorShore.r, siltBlend);
    g = lerp(g, this.colorShore.g, siltBlend);
    b = lerp(b, this.colorShore.b, siltBlend);

    // Submerged waterbed sediment.
    if (waterDepth > 0) {
      const bedFactor = smoothstep(0.0, 1.35, waterDepth);
      r = lerp(r, this.colorWaterbed.r, bedFactor);
      g = lerp(g, this.colorWaterbed.g, bedFactor);
      b = lerp(b, this.colorWaterbed.b, bedFactor);
    }

    // Steep slope slate / sandstone / limestone cliff exposure.
    const cliffFactor = smoothstep(0.32, 0.62, slope + mottle * 0.5);
    const highRockFactor = smoothstep(26, 44, height) * 0.38;
    const rockBlend = clamp01(Math.max(cliffFactor, highRockFactor));
    r = lerp(r, this.colorRock.r, rockBlend);
    g = lerp(g, this.colorRock.g, rockBlend);
    b = lerp(b, this.colorRock.b, rockBlend);

    // Dark volcanic basalt and warm oxidized caldera tint on the volcano cone.
    const volcanoDist = Math.hypot(x - this.volcanoX, z - this.volcanoZ);
    if (volcanoDist < this.volcanoBaseRadius * 0.96) {
      const radialMask =
        1 - smoothstep(this.volcanoBaseRadius * 0.42, this.volcanoBaseRadius * 0.92, volcanoDist);
      const heightMask = smoothstep(18, 38, height);
      const basaltBlend = clamp01(radialMask * heightMask);

      r = lerp(r, this.colorVolcano.r, basaltBlend);
      g = lerp(g, this.colorVolcano.g, basaltBlend);
      b = lerp(b, this.colorVolcano.b, basaltBlend);

      const calderaMask =
        (1 - smoothstep(this.volcanoRimRadius * 0.45, this.volcanoRimRadius * 1.45, volcanoDist)) *
        smoothstep(56, 74, height);
      r = lerp(r, this.colorCaldera.r, calderaMask * 0.85);
      g = lerp(g, this.colorCaldera.g, calderaMask * 0.85);
      b = lerp(b, this.colorCaldera.b, calderaMask * 0.85);
    }

    // Apply subtle organic color variation.
    const brightness = 1 + mottle * 0.65;
    out.setRGB(clamp01(r * brightness), clamp01(g * brightness), clamp01(b * brightness));
  }

  private disposeChunkMeshes(): void {
    if (this.scree) {
      this.group.remove(this.scree);
      this.scree.geometry.dispose();
      this.scree.material.dispose();
      this.scree.dispose();
      this.scree = undefined;
    }
    for (let i = 0; i < this.chunkMeshes.length; i += 1) {
      const mesh = this.chunkMeshes[i];
      this.group.remove(mesh);
      mesh.geometry.dispose();
    }
    this.chunkMeshes = [];
  }
}

// Default fallback Late Jurassic linear RGB terrain palette colors (Three.js Color working space).
const COLOR_WATERBED_SILT = new THREE.Color('#2d3326');
const COLOR_RIVER_SILT = new THREE.Color('#786c51');
const COLOR_MOSS_LOAM = new THREE.Color('#394b2a');
const COLOR_WOODLAND_EARTH = new THREE.Color('#4f4634');
const COLOR_HILL_DEFAULT = new THREE.Color('#524c3c');
const COLOR_CLIFF_ROCK = new THREE.Color('#65625a');
const COLOR_VOLCANIC_BASALT = new THREE.Color('#2e2b2b');
const COLOR_CALDERA_WARM = new THREE.Color('#5c392a');

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
