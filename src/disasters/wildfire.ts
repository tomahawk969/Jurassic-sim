import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  DisasterHazard,
  QualityLevel,
  QualityPresetConfig,
  SeasonState,
  WeatherState,
} from '../data/types';
import type { FloraSimulation } from '../flora/floraSimulation';
import type { TerrainSystem } from '../world/terrain';

const GRID_DIM = 50;
const CELL_SIZE = 10;
const GRID_HALF = 250;
const CELL_COUNT = GRID_DIM * GRID_DIM;

const WATER_FIREBREAK_DEPTH = 0.05;
const MAX_BURNING_CELLS = 220;
const CHAR_DURATION_SECONDS = 180;
const FUEL_REFRESH_INTERVAL_SECONDS = 1.6;
const FLORA_DAMAGE_RADIUS = 7.5;
const FLORA_DAMAGE_RATE_PER_SEC = 0.42;
const RAIN_EXTINGUISH_THRESHOLD = 0.12;

const STATE_UNBURNED = 0;
const STATE_BURNING = 1;
const STATE_BURNED = 2;

const FLAME_COUNTS: Record<QualityLevel, number> = {
  low: 140,
  medium: 220,
  high: 320,
};

const SMOKE_COUNTS: Record<QualityLevel, number> = {
  low: 90,
  medium: 140,
  high: 200,
};

const CHAR_MAX_INSTANCES = 650;

const NEIGHBOR_DX = [-1, 0, 1, -1, 1, -1, 0, 1];
const NEIGHBOR_DZ = [-1, -1, -1, 0, 0, 1, 1, 1];
const NEIGHBOR_DIR_X = [-0.7071, 0, 0.7071, -1, 1, -0.7071, 0, 0.7071];
const NEIGHBOR_DIR_Z = [-0.7071, -1, -0.7071, 0, 0, 0.7071, 1, 0.7071];

/**
 * Grid-based wildfire simulation (50x50 cells, 10x10m each over [-250, 250]):
 * - Enforces hard water firebreaks wherever `getWaterDepthAt > 0.05`
 * - Wind and seasonal dryness biased spread to 8 neighbors
 * - Rain (`rainIntensity > 0.12`) rapidly extinguishes burning cells
 * - Damages nearby flora and leaves charred ground decals that fade over ~180 sim s
 *
 * Uses at most 3 `InstancedMesh` draw calls when active (0 when idle).
 */
export class WildfireDisaster {
  readonly group = new THREE.Group();

  private readonly terrain: TerrainSystem;
  private readonly simRng: SeededRandom;

  private readonly cellState = new Uint8Array(CELL_COUNT);
  private readonly burnTimer = new Float32Array(CELL_COUNT);
  private readonly burnDuration = new Float32Array(CELL_COUNT);
  private readonly charTimer = new Float32Array(CELL_COUNT);
  private readonly cellFuel = new Float32Array(CELL_COUNT);
  private readonly cellSeed = new Float32Array(CELL_COUNT);
  private readonly cellHeight = new Float32Array(CELL_COUNT);
  private readonly cellQuat: THREE.Quaternion[] = new Array<THREE.Quaternion>(CELL_COUNT);

  // Active burning/burned cell index lists for O(active) iteration.
  private readonly burningList: number[] = [];
  private readonly burnedList: number[] = [];
  private readonly pendingIgnitions: number[] = [];

  private fuelRefreshTimer = 0;
  private skyDarkening = 0;
  private ashDensity = 0;
  private warmTint = 0;

  private maxFlames = 0;
  private maxSmoke = 0;

  private readonly flameGeometry: THREE.BufferGeometry;
  private readonly flameMaterial: THREE.MeshBasicMaterial;
  private flameMesh: THREE.InstancedMesh;

  private readonly smokeGeometry: THREE.BufferGeometry;
  private readonly smokeMaterial: THREE.MeshBasicMaterial;
  private smokeMesh: THREE.InstancedMesh;

  private readonly charTexture: THREE.CanvasTexture;
  private readonly charGeometry: THREE.BufferGeometry;
  private readonly charMaterial: THREE.MeshBasicMaterial;
  private readonly charMesh: THREE.InstancedMesh;

  private readonly dummy = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();
  private readonly colorFlameHot = new THREE.Color('#ffd359');
  private readonly colorFlameMid = new THREE.Color('#ff6a17');
  private readonly colorFlameLow = new THREE.Color('#c8320d');
  private readonly colorSmokeDark = new THREE.Color('#302b29');
  private readonly colorSmokeLight = new THREE.Color('#5a534f');
  private readonly colorCharFresh = new THREE.Color('#1a1512');
  private readonly colorCharFaded = new THREE.Color('#4a3c2f');
  private readonly upVector = new THREE.Vector3(0, 1, 0);
  private readonly scratchNormal = new THREE.Vector3();

  constructor(terrain: TerrainSystem, seed: string, quality: QualityPresetConfig) {
    this.group.name = 'WildfireDisaster';
    this.group.visible = false;

    this.terrain = terrain;
    this.simRng = new SeededRandom(seed).fork('wildfire-sim');

    // Precompute deterministic terrain height and decal alignment per cell.
    for (let gz = 0; gz < GRID_DIM; gz += 1) {
      const cz = cellToWorld(gz);
      for (let gx = 0; gx < GRID_DIM; gx += 1) {
        const cx = cellToWorld(gx);
        const idx = gz * GRID_DIM + gx;
        this.cellHeight[idx] = terrain.getHeightAt(cx, cz);
        this.cellSeed[idx] = this.simRng.next() * Math.PI * 2;
        const normal = terrain.getNormalAt(cx, cz, this.scratchNormal);
        this.cellQuat[idx] = new THREE.Quaternion().setFromUnitVectors(this.upVector, normal);
      }
    }

    // 1. Flickering warm flame clusters (additive glow).
    this.flameGeometry = createFlameClusterGeometry();
    this.flameMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });
    this.maxFlames = FLAME_COUNTS[quality.level];
    this.flameMesh = new THREE.InstancedMesh(
      this.flameGeometry,
      this.flameMaterial,
      this.maxFlames,
    );
    this.flameMesh.name = 'WildfireFlames';
    this.flameMesh.frustumCulled = false;
    this.flameMesh.visible = false;
    this.flameMesh.count = 0;
    this.group.add(this.flameMesh);

    // 2. Rising smoke puffs drifting downwind.
    this.smokeGeometry = createSmokePuffGeometry();
    this.smokeMaterial = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      fog: true,
    });
    this.maxSmoke = SMOKE_COUNTS[quality.level];
    this.smokeMesh = new THREE.InstancedMesh(
      this.smokeGeometry,
      this.smokeMaterial,
      this.maxSmoke,
    );
    this.smokeMesh.name = 'WildfireSmoke';
    this.smokeMesh.frustumCulled = false;
    this.smokeMesh.visible = false;
    this.smokeMesh.count = 0;
    this.group.add(this.smokeMesh);

    // 3. Charred ground decals hugging terrain slopes.
    this.charTexture = createCharDecalTexture(this.simRng.fork('char-tex'));
    this.charGeometry = new THREE.PlaneGeometry(CELL_SIZE * 1.28, CELL_SIZE * 1.28);
    this.charGeometry.rotateX(-Math.PI * 0.5);
    this.charMaterial = new THREE.MeshBasicMaterial({
      map: this.charTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      fog: true,
    });
    this.charMesh = new THREE.InstancedMesh(
      this.charGeometry,
      this.charMaterial,
      CHAR_MAX_INSTANCES,
    );
    this.charMesh.name = 'WildfireCharDecals';
    this.charMesh.frustumCulled = false;
    this.charMesh.visible = false;
    this.charMesh.count = 0;
    this.group.add(this.charMesh);

    this.applyQuality(quality);
  }

  /**
   * Attempts to ignite the cell nearest `(x, z)` that is dry and vegetated.
   * Returns false if underwater, bare rock, or already burning.
   */
  igniteAt(x: number, z: number, flora: FloraSimulation): boolean {
    if (this.burningList.length >= MAX_BURNING_CELLS) {
      return false;
    }

    this.refreshFuelGrid(flora);

    const baseGx = worldToCell(x);
    const baseGz = worldToCell(z);

    // Search immediate cell first, then 1-cell ring for nearest dry vegetated cell.
    let bestIdx = -1;
    let bestDistSq = Infinity;

    for (let dz = -2; dz <= 2; dz += 1) {
      const gz = baseGz + dz;
      if (gz < 0 || gz >= GRID_DIM) {
        continue;
      }
      for (let dx = -2; dx <= 2; dx += 1) {
        const gx = baseGx + dx;
        if (gx < 0 || gx >= GRID_DIM) {
          continue;
        }
        const idx = gz * GRID_DIM + gx;
        if (!this.canIgniteCell(idx, gx, gz)) {
          continue;
        }
        const cx = cellToWorld(gx);
        const cz = cellToWorld(gz);
        const distSq = (cx - x) * (cx - x) + (cz - z) * (cz - z);
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestIdx = idx;
        }
      }
    }

    if (bestIdx < 0) {
      return false;
    }

    this.igniteCell(bestIdx);
    // Spark one immediate adjacent dry neighbor for a convincing starting patch.
    const gx = bestIdx % GRID_DIM;
    const gz = Math.floor(bestIdx / GRID_DIM);
    for (let n = 0; n < 8; n += 1) {
      const ngx = gx + NEIGHBOR_DX[n];
      const ngz = gz + NEIGHBOR_DZ[n];
      if (ngx < 0 || ngx >= GRID_DIM || ngz < 0 || ngz >= GRID_DIM) {
        continue;
      }
      const nIdx = ngz * GRID_DIM + ngx;
      if (this.canIgniteCell(nIdx, ngx, ngz) && !this.isWaterBetween(gx, gz, ngx, ngz)) {
        this.igniteCell(nIdx);
        break;
      }
    }

    return true;
  }

  /**
   * Picks a lush dry forested cell visible in the central valley (away from water
   * and steep volcano walls) and ignites it.
   */
  igniteRandomForestSpot(flora: FloraSimulation): boolean {
    if (this.burningList.length >= MAX_BURNING_CELLS) {
      return false;
    }

    this.refreshFuelGrid(flora);
    const spawn = this.terrain.getRecommendedSpawnPoint();
    const candidates: number[] = [];
    const fallbackCandidates: number[] = [];

    for (let gz = 4; gz < GRID_DIM - 4; gz += 1) {
      const cz = cellToWorld(gz);
      for (let gx = 4; gx < GRID_DIM - 4; gx += 1) {
        const cx = cellToWorld(gx);
        const idx = gz * GRID_DIM + gx;
        if (!this.canIgniteCell(idx, gx, gz)) {
          continue;
        }
        if (this.cellHeight[idx] > 42) {
          continue;
        }
        const distToSpawn = Math.hypot(cx - spawn.x, cz - spawn.z);
        if (this.cellFuel[idx] >= 0.45 && distToSpawn > 28 && distToSpawn < 175) {
          candidates.push(idx);
        } else if (this.cellFuel[idx] >= 0.25 && distToSpawn > 18) {
          fallbackCandidates.push(idx);
        }
      }
    }

    const pool = candidates.length > 0 ? candidates : fallbackCandidates;
    if (pool.length === 0) {
      return false;
    }

    const chosenIdx = this.simRng.pick(pool);
    this.igniteCell(chosenIdx);

    // Ignite 1-2 dry neighbors so the fire is immediately recognizable from afar.
    const gx = chosenIdx % GRID_DIM;
    const gz = Math.floor(chosenIdx / GRID_DIM);
    let sparked = 0;
    for (let n = 0; n < 8 && sparked < 2; n += 1) {
      const ngx = gx + NEIGHBOR_DX[n];
      const ngz = gz + NEIGHBOR_DZ[n];
      if (ngx < 0 || ngx >= GRID_DIM || ngz < 0 || ngz >= GRID_DIM) {
        continue;
      }
      const nIdx = ngz * GRID_DIM + ngx;
      if (this.canIgniteCell(nIdx, ngx, ngz) && !this.isWaterBetween(gx, gz, ngx, ngz)) {
        this.igniteCell(nIdx);
        sparked += 1;
      }
    }

    return true;
  }

  isActive(): boolean {
    return this.burningList.length > 0;
  }

  getBurningCellCount(): number {
    return this.burningList.length;
  }

  getBurnedCellCount(): number {
    return this.burnedList.length;
  }

  /**
   * Advances wildfire burning, flora damage, wind/dryness-biased neighbor spread,
   * rain extinguishing, and charred decal fading.
   */
  step(
    dt: number,
    flora: FloraSimulation,
    weather: WeatherState,
    season: SeasonState,
  ): void {
    if (dt <= 0) {
      return;
    }

    if (this.burningList.length === 0 && this.burnedList.length === 0) {
      this.skyDarkening = 0;
      this.ashDensity = 0;
      this.warmTint = 0;
      this.group.visible = false;
      return;
    }

    this.group.visible = true;

    if (this.burningList.length > 0) {
      this.fuelRefreshTimer -= dt;
      if (this.fuelRefreshTimer <= 0) {
        this.fuelRefreshTimer = FUEL_REFRESH_INTERVAL_SECONDS;
        this.refreshFuelGrid(flora);
      }
    }

    const rain = weather.rainIntensity;
    const isRaining = rain > RAIN_EXTINGUISH_THRESHOLD;
    const extinguishRate = isRaining ? 1.0 + (rain - RAIN_EXTINGUISH_THRESHOLD) * 8.5 : 1.0;

    // Dryness & rain suppression factors for fire propagation.
    const drynessFactor =
      0.24 + clamp01(season.foliageDryness) * 1.45 + (rain <= 0.04 ? 0.25 : 0);
    const rainSpreadMult = isRaining ? Math.max(0, 1.0 - (rain - RAIN_EXTINGUISH_THRESHOLD) * 4.5) : 1.0;
    const windStrength = Math.min(2.4, weather.windStrength);
    const windX = weather.windDirectionX;
    const windZ = weather.windDirectionZ;

    this.pendingIgnitions.length = 0;

    // Update active burning cells backwards so extinguishing can swap-remove cleanly.
    for (let i = this.burningList.length - 1; i >= 0; i -= 1) {
      const idx = this.burningList[i];
      const gx = idx % GRID_DIM;
      const gz = Math.floor(idx / GRID_DIM);
      const cx = cellToWorld(gx);
      const cz = cellToWorld(gz);

      // Rising seasonal water immediately douses submerged cells.
      if (this.terrain.getWaterDepthAt(cx, cz) > WATER_FIREBREAK_DEPTH) {
        this.extinguishAtListIndex(i, false);
        continue;
      }

      // Damage living plants within cell radius.
      flora.damagePlantsInRadius(cx, cz, FLORA_DAMAGE_RADIUS, dt * FLORA_DAMAGE_RATE_PER_SEC);

      // Advance burn timer (accelerated strongly by rain).
      this.burnTimer[idx] += dt * extinguishRate;
      if (this.burnTimer[idx] >= this.burnDuration[idx]) {
        this.extinguishAtListIndex(i, true);
        continue;
      }

      // Spread attempts to 8 neighbors if allowed by weather and global cap.
      if (
        rainSpreadMult > 0.02 &&
        this.burningList.length + this.pendingIgnitions.length < MAX_BURNING_CELLS
      ) {
        for (let n = 0; n < 8; n += 1) {
          const ngx = gx + NEIGHBOR_DX[n];
          const ngz = gz + NEIGHBOR_DZ[n];
          if (ngx < 0 || ngx >= GRID_DIM || ngz < 0 || ngz >= GRID_DIM) {
            continue;
          }
          const nIdx = ngz * GRID_DIM + ngx;
          if (this.cellState[nIdx] !== STATE_UNBURNED) {
            continue;
          }
          if (!this.canIgniteCell(nIdx, ngx, ngz)) {
            continue;
          }
          if (this.isWaterBetween(gx, gz, ngx, ngz)) {
            continue;
          }

          const windDot = NEIGHBOR_DIR_X[n] * windX + NEIGHBOR_DIR_Z[n] * windZ;
          const windBias = Math.max(0.16, 1.0 + windDot * windStrength * 1.48);
          const fuelMult = Math.min(1.4, 0.35 + this.cellFuel[nIdx] * 0.95);
          const diagPenalty = n === 0 || n === 2 || n === 5 || n === 7 ? 0.72 : 1.0;

          const spreadRate = 0.055 * windBias * drynessFactor * fuelMult * diagPenalty * rainSpreadMult;
          const spreadProb = 1 - Math.exp(-spreadRate * dt);
          if (this.simRng.chance(spreadProb)) {
            this.pendingIgnitions.push(nIdx);
          }
        }
      }
    }

    for (let i = 0; i < this.pendingIgnitions.length; i += 1) {
      if (this.burningList.length >= MAX_BURNING_CELLS) {
        break;
      }
      const idx = this.pendingIgnitions[i];
      if (this.cellState[idx] === STATE_UNBURNED) {
        this.igniteCell(idx);
      }
    }

    // Age charred cells and clear them cleanly after ~180 sim seconds.
    for (let i = this.burnedList.length - 1; i >= 0; i -= 1) {
      const idx = this.burnedList[i];
      this.charTimer[idx] += dt;
      if (this.charTimer[idx] >= CHAR_DURATION_SECONDS) {
        this.cellState[idx] = STATE_UNBURNED;
        this.charTimer[idx] = 0;
        const last = this.burnedList.pop()!;
        if (i < this.burnedList.length) {
          this.burnedList[i] = last;
        }
      }
    }

    // Smooth atmospheric contribution proportional to burning area.
    const fireRatio = clamp01(this.burningList.length / 55);
    this.skyDarkening = fireRatio * 0.28;
    this.ashDensity = fireRatio * 0.34;
    this.warmTint = fireRatio * 0.42;
  }

  /**
   * Updates instanced flames, downwind smoke puffs, and terrain-hugging charred decals.
   */
  updateVisuals(simTimeSeconds: number, weather: WeatherState): void {
    const burningCount = this.burningList.length;
    const burnedCount = this.burnedList.length;

    if (burningCount === 0 && burnedCount === 0) {
      this.group.visible = false;
      this.flameMesh.visible = false;
      this.smokeMesh.visible = false;
      this.charMesh.visible = false;
      return;
    }

    this.group.visible = true;
    this.updateFlameVisuals(simTimeSeconds, weather);
    this.updateSmokeVisuals(simTimeSeconds, weather);
    this.updateCharVisuals();
  }

  /**
   * Emits clustered wildfire hazard circles so fauna flee the firefront.
   */
  getHazards(out: DisasterHazard[]): void {
    const count = this.burningList.length;
    if (count === 0) {
      return;
    }

    // Sample representative hazard clusters across the firefront (capped at 6)
    // so fauna receive smooth avoidance cues without huge hazard lists.
    const maxHazards = 6;
    const stride = Math.max(1, Math.ceil(count / maxHazards));

    for (let i = 0; i < count; i += stride) {
      const idx = this.burningList[i];
      const gx = idx % GRID_DIM;
      const gz = Math.floor(idx / GRID_DIM);
      const progress = this.burnTimer[idx] / Math.max(1, this.burnDuration[idx]);
      const intensity = clamp01(1.0 - progress * 0.35);

      out.push({
        type: 'wildfire',
        x: cellToWorld(gx),
        z: cellToWorld(gz),
        radius: 26,
        lethalRadius: 6.5,
        intensity,
      });
    }
  }

  getAtmosphereContribution(): {
    skyDarkening: number;
    ashDensity: number;
    warmTint: number;
    cameraShake: number;
  } {
    return {
      skyDarkening: this.skyDarkening,
      ashDensity: this.ashDensity,
      warmTint: this.warmTint,
      cameraShake: 0,
    };
  }

  applyQuality(quality: QualityPresetConfig): void {
    const targetFlames = FLAME_COUNTS[quality.level];
    if (targetFlames !== this.maxFlames) {
      this.maxFlames = targetFlames;
      this.group.remove(this.flameMesh);
      this.flameMesh.dispose();
      this.flameMesh = new THREE.InstancedMesh(
        this.flameGeometry,
        this.flameMaterial,
        targetFlames,
      );
      this.flameMesh.name = 'WildfireFlames';
      this.flameMesh.frustumCulled = false;
      this.flameMesh.visible = this.burningList.length > 0;
      this.flameMesh.count = 0;
      this.group.add(this.flameMesh);
    }

    const targetSmoke = SMOKE_COUNTS[quality.level];
    if (targetSmoke !== this.maxSmoke) {
      this.maxSmoke = targetSmoke;
      this.group.remove(this.smokeMesh);
      this.smokeMesh.dispose();
      this.smokeMesh = new THREE.InstancedMesh(
        this.smokeGeometry,
        this.smokeMaterial,
        targetSmoke,
      );
      this.smokeMesh.name = 'WildfireSmoke';
      this.smokeMesh.frustumCulled = false;
      this.smokeMesh.visible = this.burningList.length > 0;
      this.smokeMesh.count = 0;
      this.group.add(this.smokeMesh);
    }
  }

  dispose(): void {
    this.flameMesh.dispose();
    this.smokeMesh.dispose();
    this.charMesh.dispose();
    this.flameGeometry.dispose();
    this.flameMaterial.dispose();
    this.smokeGeometry.dispose();
    this.smokeMaterial.dispose();
    this.charTexture.dispose();
    this.charGeometry.dispose();
    this.charMaterial.dispose();
    this.burningList.length = 0;
    this.burnedList.length = 0;
    this.pendingIgnitions.length = 0;
  }

  private igniteCell(idx: number): void {
    this.cellState[idx] = STATE_BURNING;
    this.burnTimer[idx] = 0;
    this.burnDuration[idx] = this.simRng.range(18, 28);
    this.charTimer[idx] = 0;
    this.burningList.push(idx);
  }

  private extinguishAtListIndex(listIdx: number, leaveChar: boolean): void {
    const idx = this.burningList[listIdx];
    const last = this.burningList.pop()!;
    if (listIdx < this.burningList.length) {
      this.burningList[listIdx] = last;
    }

    if (leaveChar) {
      this.cellState[idx] = STATE_BURNED;
      this.charTimer[idx] = 0;
      this.burnedList.push(idx);
    } else {
      this.cellState[idx] = STATE_UNBURNED;
    }
  }

  private canIgniteCell(idx: number, gx: number, gz: number): boolean {
    if (this.cellState[idx] !== STATE_UNBURNED) {
      return false;
    }
    if (this.cellFuel[idx] < 0.08) {
      return false;
    }
    const cx = cellToWorld(gx);
    const cz = cellToWorld(gz);
    if (this.terrain.getWaterDepthAt(cx, cz) > WATER_FIREBREAK_DEPTH) {
      return false;
    }
    // Skip bare high-elevation rocky peaks / volcanic rim.
    if (this.cellHeight[idx] > 56) {
      return false;
    }
    return true;
  }

  private isWaterBetween(gx1: number, gz1: number, gx2: number, gz2: number): boolean {
    const mx = (cellToWorld(gx1) + cellToWorld(gx2)) * 0.5;
    const mz = (cellToWorld(gz1) + cellToWorld(gz2)) * 0.5;
    return this.terrain.getWaterDepthAt(mx, mz) > WATER_FIREBREAK_DEPTH;
  }

  private refreshFuelGrid(flora: FloraSimulation): void {
    this.cellFuel.fill(0);
    const pool = flora.getPool();
    const capacity = flora.getPoolCapacity();

    for (let i = 0; i < capacity; i += 1) {
      const plant = pool[i];
      if (!plant.active || plant.stage === 'dead' || plant.stage === 'seed') {
        continue;
      }
      const gx = worldToCell(plant.x);
      const gz = worldToCell(plant.z);
      if (gx < 0 || gx >= GRID_DIM || gz < 0 || gz >= GRID_DIM) {
        continue;
      }
      const idx = gz * GRID_DIM + gx;
      const stageWeight = plant.stage === 'sapling' ? 0.2 : plant.stage === 'mature' ? 0.42 : 0.35;
      this.cellFuel[idx] = Math.min(1.0, this.cellFuel[idx] + stageWeight * plant.health);
    }
  }

  private updateFlameVisuals(simTimeSeconds: number, weather: WeatherState): void {
    const burningCount = this.burningList.length;
    if (burningCount === 0) {
      this.flameMesh.visible = false;
      this.flameMesh.count = 0;
      return;
    }

    this.flameMesh.visible = true;
    const windTiltX = weather.windDirectionX * Math.min(0.45, weather.windStrength * 0.24);
    const windTiltZ = weather.windDirectionZ * Math.min(0.45, weather.windStrength * 0.24);

    // Emit up to 2 flame clusters per cell when budget allows; stride across
    // the full active firefront when burning cells exceed maxFlames.
    const stride = Math.max(1, Math.ceil(burningCount / this.maxFlames));
    const perCell = burningCount * 2 <= this.maxFlames ? 2 : 1;
    let instanceIdx = 0;

    for (let i = 0; i < burningCount && instanceIdx < this.maxFlames; i += stride) {
      const idx = this.burningList[i];
      const gx = idx % GRID_DIM;
      const gz = Math.floor(idx / GRID_DIM);
      const cx = cellToWorld(gx);
      const cz = cellToWorld(gz);
      const cy = this.cellHeight[idx];
      const seed = this.cellSeed[idx];

      const burnFrac = clamp01(this.burnTimer[idx] / Math.max(1, this.burnDuration[idx]));
      // Quick flare-up at ignition, then gradual taper as fuel is consumed.
      const envelope = burnFrac < 0.12 ? lerp(0.55, 1.0, burnFrac / 0.12) : lerp(1.0, 0.3, (burnFrac - 0.12) / 0.88);
      const fuelSize = lerp(0.75, 1.35, this.cellFuel[idx]);

      for (let sub = 0; sub < perCell && instanceIdx < this.maxFlames; sub += 1) {
        const subPhase = seed + sub * 2.4;
        const flicker = 0.82 + 0.26 * Math.sin(simTimeSeconds * 9.5 + subPhase) + 0.14 * Math.sin(simTimeSeconds * 16.2 + subPhase * 1.7);
        const offsetR = perCell > 1 ? 2.4 : 0.8;
        const fx = cx + Math.cos(subPhase) * offsetR;
        const fz = cz + Math.sin(subPhase) * offsetR;
        const fy = sub === 0 ? cy : this.terrain.getHeightAt(fx, fz);

        const scaleXZ = (2.7 + sub * 0.5) * fuelSize * lerp(0.65, 1.05, envelope);
        const scaleY = (5.6 + sub * 1.1) * fuelSize * envelope * flicker;

        this.dummy.position.set(fx, fy - 0.1, fz);
        this.dummy.rotation.set(
          windTiltZ + Math.sin(simTimeSeconds * 6.3 + subPhase) * 0.1,
          subPhase + simTimeSeconds * 0.4,
          -windTiltX + Math.cos(simTimeSeconds * 7.1 + subPhase) * 0.1,
        );
        this.dummy.scale.set(scaleXZ, scaleY, scaleXZ);
        this.dummy.updateMatrix();
        this.flameMesh.setMatrixAt(instanceIdx, this.dummy.matrix);

        const heat = clamp01(0.55 + 0.35 * Math.sin(simTimeSeconds * 11.4 + subPhase) - burnFrac * 0.25);
        if (heat > 0.65) {
          this.scratchColor.copy(this.colorFlameMid).lerp(this.colorFlameHot, (heat - 0.65) / 0.35);
        } else {
          this.scratchColor.copy(this.colorFlameLow).lerp(this.colorFlameMid, heat / 0.65);
        }
        this.flameMesh.setColorAt(instanceIdx, this.scratchColor);
        instanceIdx += 1;
      }
    }

    this.flameMesh.count = instanceIdx;
    this.flameMesh.instanceMatrix.needsUpdate = true;
    if (this.flameMesh.instanceColor) {
      this.flameMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateSmokeVisuals(simTimeSeconds: number, weather: WeatherState): void {
    const burningCount = this.burningList.length;
    if (burningCount === 0) {
      this.smokeMesh.visible = false;
      this.smokeMesh.count = 0;
      return;
    }

    this.smokeMesh.visible = true;
    const driftScale = 12 + weather.windStrength * 16;
    const stride = Math.max(1, Math.ceil(burningCount / this.maxSmoke));
    let instanceIdx = 0;

    for (let i = 0; i < burningCount && instanceIdx < this.maxSmoke; i += stride) {
      const idx = this.burningList[i];
      const gx = idx % GRID_DIM;
      const gz = Math.floor(idx / GRID_DIM);
      const cx = cellToWorld(gx);
      const cz = cellToWorld(gz);
      const cy = this.cellHeight[idx];
      const seed = this.cellSeed[idx];

      // Up to 2 rising puffs per sampled cell when room allows.
      const puffsPerSample = burningCount * 2 <= this.maxSmoke ? 2 : 1;
      for (let p = 0; p < puffsPerSample && instanceIdx < this.maxSmoke; p += 1) {
        const life = ((simTimeSeconds * 0.22 + seed * 0.159 + p * 0.5) % 1 + 1) % 1;
        const rise = 4.5 + Math.pow(life, 0.85) * 32;
        const drift = Math.pow(life, 1.35) * driftScale;
        const sx = cx + weather.windDirectionX * drift + Math.sin(seed + life * 4) * 2.2;
        const sz = cz + weather.windDirectionZ * drift + Math.cos(seed + life * 4) * 2.2;
        const sy = cy + rise;

        const scaleEnd = life > 0.78 ? lerp(1.0, 0.2, (life - 0.78) / 0.22) : 1.0;
        const scale = lerp(2.6, 8.2, life) * scaleEnd;

        this.dummy.position.set(sx, sy, sz);
        this.dummy.rotation.set(life * 1.4, seed + life * 2.2, 0);
        this.dummy.scale.set(scale * 1.12, scale * 0.82, scale * 1.12);
        this.dummy.updateMatrix();
        this.smokeMesh.setMatrixAt(instanceIdx, this.dummy.matrix);

        this.scratchColor.copy(this.colorSmokeDark).lerp(this.colorSmokeLight, life);
        this.smokeMesh.setColorAt(instanceIdx, this.scratchColor);
        instanceIdx += 1;
      }
    }

    this.smokeMesh.count = instanceIdx;
    this.smokeMesh.instanceMatrix.needsUpdate = true;
    if (this.smokeMesh.instanceColor) {
      this.smokeMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateCharVisuals(): void {
    const total = this.burningList.length + this.burnedList.length;
    if (total === 0) {
      this.charMesh.visible = false;
      this.charMesh.count = 0;
      return;
    }

    this.charMesh.visible = true;
    let instanceIdx = 0;

    // Show fresh dark soot under actively burning cells.
    for (let i = 0; i < this.burningList.length && instanceIdx < CHAR_MAX_INSTANCES; i += 1) {
      const idx = this.burningList[i];
      const gx = idx % GRID_DIM;
      const gz = Math.floor(idx / GRID_DIM);
      const scale = lerp(0.65, 1.05, Math.min(1, this.burnTimer[idx] / 6));

      this.dummy.position.set(cellToWorld(gx), this.cellHeight[idx] + 0.16, cellToWorld(gz));
      this.dummy.quaternion.copy(this.cellQuat[idx]);
      this.dummy.scale.set(scale, 1, scale);
      this.dummy.updateMatrix();
      this.charMesh.setMatrixAt(instanceIdx, this.dummy.matrix);
      this.charMesh.setColorAt(instanceIdx, this.colorCharFresh);
      instanceIdx += 1;
    }

    // Show fading charred decals over cooled burned cells.
    for (let i = 0; i < this.burnedList.length && instanceIdx < CHAR_MAX_INSTANCES; i += 1) {
      const idx = this.burnedList[i];
      const gx = idx % GRID_DIM;
      const gz = Math.floor(idx / GRID_DIM);
      const fade = clamp01(this.charTimer[idx] / CHAR_DURATION_SECONDS);
      const scale = lerp(1.05, 0.25, fade * fade);

      this.dummy.position.set(cellToWorld(gx), this.cellHeight[idx] + 0.16, cellToWorld(gz));
      this.dummy.quaternion.copy(this.cellQuat[idx]);
      this.dummy.scale.set(scale, 1, scale);
      this.dummy.updateMatrix();
      this.charMesh.setMatrixAt(instanceIdx, this.dummy.matrix);

      this.scratchColor.copy(this.colorCharFresh).lerp(this.colorCharFaded, fade);
      this.charMesh.setColorAt(instanceIdx, this.scratchColor);
      instanceIdx += 1;
    }

    this.charMesh.count = instanceIdx;
    this.charMesh.instanceMatrix.needsUpdate = true;
    if (this.charMesh.instanceColor) {
      this.charMesh.instanceColor.needsUpdate = true;
    }
  }
}

/**
 * Multi-tongue crossed flame geometry with vertical hot-base-to-crimson-tip vertex colors.
 */
function createFlameClusterGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const tongues = [
    { angle: 0, width: 0.48, height: 1.0, offsetX: 0, offsetZ: 0 },
    { angle: 1.05, width: 0.4, height: 0.86, offsetX: 0.14, offsetZ: 0.08 },
    { angle: 2.1, width: 0.38, height: 0.78, offsetX: -0.14, offsetZ: 0.06 },
  ];

  let vOffset = 0;
  for (let i = 0; i < tongues.length; i += 1) {
    const t = tongues[i];
    const cosA = Math.cos(t.angle);
    const sinA = Math.sin(t.angle);
    const hw = t.width;

    // 5-vertex tapered flame diamond/blade
    const localVerts: Array<[number, number, number, number, number, number]> = [
      [-hw * 0.65, 0.0, 0, 1.0, 0.86, 0.45],
      [hw * 0.65, 0.0, 0, 1.0, 0.86, 0.45],
      [hw, t.height * 0.38, 0, 1.0, 0.48, 0.14],
      [-hw, t.height * 0.38, 0, 1.0, 0.48, 0.14],
      [0.0, t.height, 0, 0.82, 0.16, 0.05],
    ];

    for (let v = 0; v < localVerts.length; v += 1) {
      const [lx, ly, lz, r, g, b] = localVerts[v];
      positions.push(
        t.offsetX + lx * cosA - lz * sinA,
        ly,
        t.offsetZ + lx * sinA + lz * cosA,
      );
      colors.push(r, g, b);
    }

    indices.push(
      vOffset, vOffset + 1, vOffset + 2,
      vOffset, vOffset + 2, vOffset + 3,
      vOffset + 3, vOffset + 2, vOffset + 4,
    );
    vOffset += localVerts.length;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function createSmokePuffGeometry(): THREE.BufferGeometry {
  const geom = new THREE.IcosahedronGeometry(1, 0);
  const pos = geom.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i += 1) {
    const shade = lerp(0.55, 1.0, clamp01((pos.getY(i) + 1) * 0.5));
    const idx = i * 3;
    colors[idx] = shade;
    colors[idx + 1] = shade;
    colors[idx + 2] = shade;
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Generates a tiny procedural soft soot radial decal texture with transparent edges
 * so charred cells blend naturally across terrain without harsh square boundaries.
 */
function createCharDecalTexture(rng: SeededRandom): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 4, half, half, half);
    grad.addColorStop(0.0, 'rgba(255,255,255,0.92)');
    grad.addColorStop(0.52, 'rgba(255,255,255,0.68)');
    grad.addColorStop(0.84, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Subtle organic soot speckles inside the core.
    for (let i = 0; i < 18; i += 1) {
      const rx = half + rng.range(-16, 16);
      const ry = half + rng.range(-16, 16);
      const r = rng.range(3, 8);
      ctx.fillStyle = `rgba(255,255,255,${rng.range(0.08, 0.25).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(rx, ry, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

function worldToCell(coord: number): number {
  return Math.floor((coord + GRID_HALF) / CELL_SIZE);
}

function cellToWorld(cell: number): number {
  return -GRID_HALF + (cell + 0.5) * CELL_SIZE;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
