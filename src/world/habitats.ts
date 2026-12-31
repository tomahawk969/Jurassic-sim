import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type { EraConfig, EraId, QualityPresetConfig } from '../data/types';
import { TerrainSystem, WORLD_HALF_SIZE, type RiverPathNode, type VolcanoInfo } from './terrain';

export type HabitatSiteKind = 'shelter' | 'den' | 'basking' | 'roost' | 'nesting';

export interface HabitatSite {
  id: string;
  kind: HabitatSiteKind;
  x: number;
  y: number;
  z: number;
  facing: number;
  radius: number;
}

export interface HabitatAnchors {
  shelters: readonly HabitatSite[];
  dens: readonly HabitatSite[];
  basking: readonly HabitatSite[];
  roosts: readonly HabitatSite[];
  nesting: readonly HabitatSite[];
}

export interface ExclusionZone {
  x: number;
  z: number;
  radius: number;
}

interface CandidatePoint {
  x: number;
  y: number;
  z: number;
  facing: number;
  score: number;
}

interface EraHabitatPalette {
  shelterRock: THREE.Color;
  shelterStrata: THREE.Color;
  shelterShadow: THREE.Color;
  shelterMoss: THREE.Color;
  shelterFloor: THREE.Color;
  denBasalt: THREE.Color;
  denRidge: THREE.Color;
  denInterior: THREE.Color;
  denFloor: THREE.Color;
  boneLight: THREE.Color;
  boneShade: THREE.Color;
  baskingStoneDry: THREE.Color;
  baskingStoneWet: THREE.Color;
  woodDry: THREE.Color;
  woodWet: THREE.Color;
  woodMoss: THREE.Color;
  roostRock: THREE.Color;
  roostGuano: THREE.Color;
  nestingCenter: THREE.Color;
  nestingRim: THREE.Color;
  nestingMoss: THREE.Color;
  pebbleLight: THREE.Color;
  pebbleDark: THREE.Color;
  fernBase: THREE.Color;
  fernTip: THREE.Color;
}

const SHELTER_RADIUS = 4.2;
const DEN_RADIUS = 4.4;
const BASKING_RADIUS = 2.6;
const ROOST_RADIUS = 2.4;
const NESTING_RADIUS = 3.5;

const SHELTER_EXCLUSION_RADIUS = 7.2;
const DEN_EXCLUSION_RADIUS = 7.6;
const NESTING_EXCLUSION_RADIUS = 5.2;
const ROOST_EXCLUSION_RADIUS = 4.2;
const BASKING_EXCLUSION_RADIUS = 3.8;

const MIN_SHELTERS = 3;
const MIN_DENS = 2;
const MIN_BASKING = 4;
const MIN_ROOSTS = 2;
const MIN_NESTING = 3;

const TARGET_SHELTERS = 5;
const TARGET_DENS = 3;
const TARGET_BASKING = 6;
const TARGET_ROOSTS = 4;
const TARGET_NESTING = 4;

const SCRATCH_VEC_A = new THREE.Vector3();
const SCRATCH_VEC_B = new THREE.Vector3();
const SCRATCH_VEC_C = new THREE.Vector3();
const SCRATCH_TANGENT = new THREE.Vector3();
const SCRATCH_RIGHT = new THREE.Vector3();
const SCRATCH_UP = new THREE.Vector3();
const SCRATCH_COLOR = new THREE.Color();
const SCRATCH_NORMAL = new THREE.Vector3();

/**
 * Deterministic, terrain-grounded 3D animal-habitat layer across all three Mesozoic eras:
 * - Rock-overhang storm shelters with cantilevered layered sandstone/basalt roofs
 * - Dark basalt predator dens with shadowed interiors and weathered bone scatter
 * - Riparian sunlit basking slabs and half-submerged mossy driftwood logs
 * - High cliff-ledge stick roosts with guano-dusted perches for flying pterosaurs
 * - Flat sunlit sandy/leaf-litter nesting clearings with perimeter pebbles and low ferns
 */
export class WorldHabitats {
  readonly group = new THREE.Group();

  private readonly anchors: HabitatAnchors;
  private readonly exclusionZones: readonly ExclusionZone[];
  private readonly managedMeshes: THREE.Mesh[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  constructor(
    terrain: TerrainSystem,
    era: EraConfig,
    seed: string,
    quality: QualityPresetConfig,
    extraExclusionZones: ReadonlyArray<ExclusionZone> = [],
  ) {
    this.group.name = `WorldHabitats_${era.id}`;

    const rng = new SeededRandom(`${seed}::habitats::${era.id}`);
    const palette = createEraHabitatPalette(era.id, terrain);
    const lake = terrain.getLakeInfo();
    const volcano = terrain.getVolcanoInfo();
    const riverPath = terrain.getRiverPath();
    const spawn = terrain.getRecommendedSpawnPoint();
    const waterfallAvoid = collectWaterfallPoints(riverPath);

    const occupied: HabitatSite[] = [];

    const shelters = this.selectShelterSites(
      rng.fork('sites-shelters'),
      terrain,
      lake,
      volcano,
      spawn,
      waterfallAvoid,
      extraExclusionZones,
      occupied,
    );
    occupied.push(...shelters);

    const dens = this.selectDenSites(
      rng.fork('sites-dens'),
      terrain,
      lake,
      volcano,
      spawn,
      waterfallAvoid,
      extraExclusionZones,
      occupied,
    );
    occupied.push(...dens);

    const roosts = this.selectRoostSites(
      rng.fork('sites-roosts'),
      terrain,
      lake,
      volcano,
      spawn,
      waterfallAvoid,
      extraExclusionZones,
      occupied,
    );
    occupied.push(...roosts);

    const nesting = this.selectNestingSites(
      rng.fork('sites-nesting'),
      terrain,
      lake,
      volcano,
      spawn,
      waterfallAvoid,
      extraExclusionZones,
      occupied,
    );
    occupied.push(...nesting);

    const basking = this.selectBaskingSites(
      rng.fork('sites-basking'),
      terrain,
      lake,
      riverPath,
      volcano,
      spawn,
      extraExclusionZones,
      occupied,
    );
    occupied.push(...basking);

    this.anchors = {
      shelters: Object.freeze(shelters),
      dens: Object.freeze(dens),
      basking: Object.freeze(basking),
      roosts: Object.freeze(roosts),
      nesting: Object.freeze(nesting),
    };

    const exclusions: ExclusionZone[] = [];
    for (const s of shelters) {
      exclusions.push({ x: s.x, z: s.z, radius: SHELTER_EXCLUSION_RADIUS });
    }
    for (const d of dens) {
      exclusions.push({ x: d.x, z: d.z, radius: DEN_EXCLUSION_RADIUS });
    }
    for (const n of nesting) {
      exclusions.push({ x: n.x, z: n.z, radius: NESTING_EXCLUSION_RADIUS });
    }
    for (const r of roosts) {
      exclusions.push({ x: r.x, z: r.z, radius: ROOST_EXCLUSION_RADIUS });
    }
    for (const b of basking) {
      exclusions.push({ x: b.x, z: b.z, radius: BASKING_EXCLUSION_RADIUS });
    }
    this.exclusionZones = Object.freeze(exclusions);

    // Build merged geometry layers for each habitat material family (low draw-call footprint).
    this.buildAllMeshes(rng.fork('geometry'), terrain, palette);
    this.applyQuality(quality);
  }

  getAnchors(): HabitatAnchors {
    return this.anchors;
  }

  getExclusionZones(): ReadonlyArray<{ x: number; z: number; radius: number }> {
    return this.exclusionZones;
  }

  applyQuality(quality: QualityPresetConfig): void {
    for (let i = 0; i < this.managedMeshes.length; i += 1) {
      const mesh = this.managedMeshes[i];
      mesh.castShadow = quality.shadowsEnabled;
      mesh.receiveShadow = true;
    }
  }

  dispose(): void {
    for (let i = 0; i < this.managedMeshes.length; i += 1) {
      const mesh = this.managedMeshes[i];
      if (mesh instanceof THREE.InstancedMesh) {
        mesh.dispose();
      }
    }
    for (let i = 0; i < this.geometries.length; i += 1) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i += 1) {
      this.materials[i].dispose();
    }
    this.group.clear();
    this.managedMeshes.length = 0;
    this.geometries.length = 0;
    this.materials.length = 0;
  }

  // ---------------------------------------------------------------------------
  // Site Selection (deterministic grid + shoreline/flank sampling + relaxation)
  // ---------------------------------------------------------------------------

  private selectShelterSites(
    rng: SeededRandom,
    terrain: TerrainSystem,
    lake: { center: THREE.Vector2; radius: number },
    volcano: VolcanoInfo,
    spawn: THREE.Vector3,
    waterfallAvoid: ReadonlyArray<{ x: number; z: number }>,
    extraExclusions: ReadonlyArray<ExclusionZone>,
    occupied: readonly HabitatSite[],
  ): HabitatSite[] {
    const waterBase = terrain.waterLevel;
    const effectiveWater = Math.max(waterBase, terrain.getEffectiveWaterLevel());
    const limit = WORLD_HALF_SIZE - 20;

    const evaluateTier = (
      minAbove: number,
      maxAbove: number,
      minSlope: number,
      maxSlope: number,
      maxRelief: number,
      minSpacing: number,
      existing: HabitatSite[],
    ): void => {
      if (existing.length >= TARGET_SHELTERS) return;
      const candidates: CandidatePoint[] = [];
      const step = 14;

      for (let gx = -limit; gx <= limit; gx += step) {
        for (let gz = -limit; gz <= limit; gz += step) {
          const x = gx + rng.range(-5.2, 5.2);
          const z = gz + rng.range(-5.2, 5.2);
          if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
          if (Math.hypot(x - spawn.x, z - spawn.z) < 16) continue;
          if (isInsideExclusions(x, z, SHELTER_EXCLUSION_RADIUS, extraExclusions)) continue;
          if (terrain.isInRiverChannel(x, z, 8.0)) continue;
          if (isNearPoints(x, z, waterfallAvoid, 20)) continue;

          const distLake = Math.hypot(x - lake.center.x, z - lake.center.y);
          if (distLake < lake.radius * 0.96) continue;
          const distVol = Math.hypot(x - volcano.x, z - volcano.z);
          if (distVol < Math.max(volcano.rimRadius * 2.3, 38)) continue;

          const sample = terrain.sampleAt(x, z);
          const above = sample.height - waterBase;
          if (sample.waterDepth > 0 || sample.height < effectiveWater + 0.8) continue;
          if (above < minAbove || above > maxAbove) continue;
          if (sample.slope < minSlope || sample.slope > maxSlope) continue;

          const relief = measureFootprintRelief(terrain, x, z, 4.2, effectiveWater + 0.3);
          if (!relief.allDry || relief.span > maxRelief) continue;

          const normal = terrain.getNormalAt(x, z, SCRATCH_NORMAL);
          const facing = computeDownhillValleyFacing(normal, x, z, lake.center.x, lake.center.y);

          // Reward hillside benches facing toward the valley floor at scenic mid-elevation
          const toValleyX = lake.center.x - x;
          const toValleyZ = lake.center.y - z;
          const toValLen = Math.hypot(toValleyX, toValleyZ) || 1;
          const align =
            (Math.sin(facing) * toValleyX + Math.cos(facing) * toValleyZ) / toValLen;
          const elevPref = 1 - Math.min(1, Math.abs(above - 8.5) / 14);
          const slopePref = 1 - Math.min(1, Math.abs(sample.slope - 0.16) / 0.22);
          const valleyProx = 1 - Math.min(1, Math.abs(distLake - (lake.radius + 58)) / 130);
          const score =
            elevPref * 2.1 +
            slopePref * 2.0 +
            (align * 0.5 + 0.5) * 1.6 +
            valleyProx * 1.1 +
            rng.range(0, 0.35);

          candidates.push({ x, y: sample.height, z, facing, score });
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      pickSpacedCandidates(
        candidates,
        existing,
        occupied,
        TARGET_SHELTERS,
        minSpacing,
        'shelter',
        SHELTER_RADIUS,
      );
    };

    const chosen: HabitatSite[] = [];
    evaluateTier(1.8, 20.5, 0.06, 0.34, 2.5, 34, chosen);
    evaluateTier(1.5, 22.0, 0.02, 0.42, 3.2, 32, chosen);
    if (chosen.length < MIN_SHELTERS) {
      evaluateTier(1.0, 28.0, 0.0, 0.52, 4.5, 24, chosen);
    }
    return chosen;
  }

  private selectDenSites(
    rng: SeededRandom,
    terrain: TerrainSystem,
    lake: { center: THREE.Vector2; radius: number },
    volcano: VolcanoInfo,
    spawn: THREE.Vector3,
    waterfallAvoid: ReadonlyArray<{ x: number; z: number }>,
    extraExclusions: ReadonlyArray<ExclusionZone>,
    occupied: readonly HabitatSite[],
  ): HabitatSite[] {
    const waterBase = terrain.waterLevel;
    const effectiveWater = Math.max(waterBase, terrain.getEffectiveWaterLevel());
    const limit = WORLD_HALF_SIZE - 20;

    const evaluateTier = (
      minAbove: number,
      maxAbove: number,
      minSlope: number,
      maxSlope: number,
      maxRelief: number,
      minSpacing: number,
      existing: HabitatSite[],
    ): void => {
      if (existing.length >= TARGET_DENS) return;
      const candidates: CandidatePoint[] = [];

      const considerPoint = (x: number, z: number, flankBonus: number): void => {
        if (Math.abs(x) > limit || Math.abs(z) > limit) return;
        if (Math.hypot(x - spawn.x, z - spawn.z) < 20) return;
        if (isInsideExclusions(x, z, DEN_EXCLUSION_RADIUS, extraExclusions)) return;
        if (terrain.isInRiverChannel(x, z, 8.5)) return;
        if (isNearPoints(x, z, waterfallAvoid, 22)) return;

        const distLake = Math.hypot(x - lake.center.x, z - lake.center.y);
        if (distLake < lake.radius * 0.98) return;
        const distVol = Math.hypot(x - volcano.x, z - volcano.z);
        if (distVol < Math.max(volcano.rimRadius * 2.25, 38)) return;

        const sample = terrain.sampleAt(x, z);
        const above = sample.height - waterBase;
        if (sample.waterDepth > 0 || sample.height < effectiveWater + 1.2) return;
        if (above < minAbove || above > maxAbove) return;
        if (sample.height > volcano.summitY - 24) return;
        if (sample.slope < minSlope || sample.slope > maxSlope) return;

        const relief = measureFootprintRelief(terrain, x, z, 4.4, effectiveWater + 0.4);
        if (!relief.allDry || relief.span > maxRelief) return;

        const normal = terrain.getNormalAt(x, z, SCRATCH_NORMAL);
        const facing = computeDownhillValleyFacing(normal, x, z, lake.center.x, lake.center.y);

        // Favor rugged volcanic foothills and outer rocky benches
        const volFlankPref =
          distVol <= volcano.baseRadius * 1.45
            ? 1 - Math.abs(distVol - volcano.baseRadius * 0.92) / (volcano.baseRadius * 0.75)
            : 0.15;
        const slopePref = 1 - Math.min(1, Math.abs(sample.slope - 0.22) / 0.24);
        const elevPref = 1 - Math.min(1, Math.abs(above - 12.0) / 16);
        const score =
          volFlankPref * 2.8 +
          flankBonus +
          slopePref * 1.9 +
          elevPref * 1.3 +
          rng.range(0, 0.35);

        candidates.push({ x, y: sample.height, z, facing, score });
      };

      // Dense concentric scan around volcano foothills
      for (let ring = 0; ring < 4; ring += 1) {
        const dist = volcano.baseRadius * (0.58 + ring * 0.22);
        const segs = 28;
        for (let s = 0; s < segs; s += 1) {
          const ang = (s / segs) * Math.PI * 2 + rng.range(-0.08, 0.08);
          const x = volcano.x + Math.cos(ang) * dist;
          const z = volcano.z + Math.sin(ang) * dist;
          considerPoint(x, z, 0.75);
        }
      }

      // Broad foothill grid across the valley perimeter
      const step = 18;
      for (let gx = -limit; gx <= limit; gx += step) {
        for (let gz = -limit; gz <= limit; gz += step) {
          considerPoint(gx + rng.range(-6, 6), gz + rng.range(-6, 6), 0);
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      pickSpacedCandidates(
        candidates,
        existing,
        occupied,
        TARGET_DENS,
        minSpacing,
        'den',
        DEN_RADIUS,
      );
    };

    const chosen: HabitatSite[] = [];
    evaluateTier(2.8, 25.0, 0.09, 0.38, 2.8, 48, chosen);
    evaluateTier(2.5, 26.0, 0.04, 0.45, 3.6, 45, chosen);
    if (chosen.length < MIN_DENS) {
      evaluateTier(1.5, 32.0, 0.0, 0.54, 4.8, 32, chosen);
    }
    return chosen;
  }

  private selectBaskingSites(
    rng: SeededRandom,
    terrain: TerrainSystem,
    lake: { center: THREE.Vector2; radius: number },
    riverPath: readonly RiverPathNode[],
    volcano: VolcanoInfo,
    spawn: THREE.Vector3,
    extraExclusions: ReadonlyArray<ExclusionZone>,
    occupied: readonly HabitatSite[],
  ): HabitatSite[] {
    const waterBase = terrain.waterLevel;
    const effectiveWater = terrain.getEffectiveWaterLevel();
    const limit = WORLD_HALF_SIZE - 18;

    const evaluateTier = (
      minH: number,
      maxH: number,
      maxSlope: number,
      requireDryNow: boolean,
      minSpacing: number,
      existing: HabitatSite[],
    ): void => {
      if (existing.length >= TARGET_BASKING) return;
      const lakeCandidates: CandidatePoint[] = [];
      const riverCandidates: CandidatePoint[] = [];

      const testShorePoint = (
        x: number,
        z: number,
        bucket: CandidatePoint[],
        sunBonus: number,
      ): void => {
        if (Math.abs(x) > limit || Math.abs(z) > limit) return;
        if (Math.hypot(x - spawn.x, z - spawn.z) < 12) return;
        if (isInsideExclusions(x, z, BASKING_RADIUS + 1.5, extraExclusions)) return;
        if (Math.hypot(x - volcano.x, z - volcano.z) < volcano.rimRadius * 2.2) return;

        const sample = terrain.sampleAt(x, z);
        if (sample.height < minH || sample.height > maxH) return;
        if (requireDryNow && sample.height < effectiveWater + 0.02) return;
        if (sample.slope >= maxSlope) return;

        // Verify water lies immediately ahead and compute exact facing toward open water
        const waterFacing = findWaterFacingDirection(terrain, x, z, waterBase);
        if (waterFacing === null) return;

        const idealH = waterBase + 0.28;
        const hScore = 1 - Math.min(1, Math.abs(sample.height - idealH) / 0.35);
        const slopeScore = 1 - sample.slope / Math.max(0.05, maxSlope);
        const score = hScore * 2.0 + slopeScore * 1.8 + sunBonus + rng.range(0, 0.35);

        bucket.push({
          x,
          y: sample.height,
          z,
          facing: waterFacing,
          score,
        });
      };

      // 1. Ray-march radially around the central lake shoreline (64 bearings)
      const lakeBearings = 64;
      for (let i = 0; i < lakeBearings; i += 1) {
        const ang = (i / lakeBearings) * Math.PI * 2 + rng.range(-0.025, 0.025);
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        for (let r = lake.radius * 0.68; r <= lake.radius * 1.48; r += 1.4) {
          const x = lake.center.x + cosA * r;
          const z = lake.center.y + sinA * r;
          const h = terrain.getHeightAt(x, z);
          if (h >= minH && h <= maxH) {
            testShorePoint(x, z, lakeCandidates, 0.3);
            break;
          }
        }
      }

      // 2. Ray-march laterally across both banks of the lower/mid river (t in 0.36..0.88)
      for (let i = 0; i < riverPath.length; i += 2) {
        const node = riverPath[i];
        if (node.t < 0.36 || node.t > 0.88) continue;
        const px = -node.tz;
        const pz = node.tx;
        for (const side of [-1, 1]) {
          for (let off = node.halfWidth * 0.55; off <= node.halfWidth * 1.75; off += 1.4) {
            const x = node.x + px * side * off;
            const z = node.z + pz * side * off;
            const h = terrain.getHeightAt(x, z);
            if (h >= minH && h <= maxH) {
              testShorePoint(x, z, riverCandidates, 0.45);
              break;
            }
          }
        }
      }

      lakeCandidates.sort((a, b) => b.score - a.score);
      riverCandidates.sort((a, b) => b.score - a.score);

      // Interleave river and lake candidates so basking sites span both shoreline ecosystems
      const merged: CandidatePoint[] = [];
      const maxLen = Math.max(lakeCandidates.length, riverCandidates.length);
      for (let i = 0; i < maxLen; i += 1) {
        if (i < lakeCandidates.length) merged.push(lakeCandidates[i]);
        if (i < riverCandidates.length) merged.push(riverCandidates[i]);
      }

      pickSpacedCandidates(
        merged,
        existing,
        occupied,
        TARGET_BASKING,
        minSpacing,
        'basking',
        BASKING_RADIUS,
      );
    };

    const chosen: HabitatSite[] = [];
    evaluateTier(waterBase + 0.08, waterBase + 0.55, 0.24, true, 24, chosen);
    evaluateTier(waterBase + 0.08, waterBase + 0.55, 0.24, false, 22, chosen);
    if (chosen.length < MIN_BASKING) {
      evaluateTier(waterBase + 0.05, waterBase + 0.95, 0.34, false, 18, chosen);
    }
    return chosen;
  }

  private selectRoostSites(
    rng: SeededRandom,
    terrain: TerrainSystem,
    lake: { center: THREE.Vector2; radius: number },
    volcano: VolcanoInfo,
    spawn: THREE.Vector3,
    waterfallAvoid: ReadonlyArray<{ x: number; z: number }>,
    extraExclusions: ReadonlyArray<ExclusionZone>,
    occupied: readonly HabitatSite[],
  ): HabitatSite[] {
    const waterBase = terrain.waterLevel;
    const limit = WORLD_HALF_SIZE - 16;

    const evaluateTier = (
      minAbove: number,
      maxAbove: number,
      minSlope: number,
      maxSlope: number,
      minVolDist: number,
      minSpacing: number,
      existing: HabitatSite[],
    ): void => {
      if (existing.length >= TARGET_ROOSTS) return;
      const candidates: CandidatePoint[] = [];
      const step = 14;

      for (let gx = -limit; gx <= limit; gx += step) {
        for (let gz = -limit; gz <= limit; gz += step) {
          const x = gx + rng.range(-5, 5);
          const z = gz + rng.range(-5, 5);
          if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
          if (Math.hypot(x - spawn.x, z - spawn.z) < 18) continue;
          if (isInsideExclusions(x, z, ROOST_RADIUS + 2.0, extraExclusions)) continue;
          if (terrain.isInRiverChannel(x, z, 5.5)) continue;
          if (isNearPoints(x, z, waterfallAvoid, 16)) continue;

          const distVol = Math.hypot(x - volcano.x, z - volcano.z);
          if (distVol < minVolDist) continue;

          const sample = terrain.sampleAt(x, z);
          const above = sample.height - waterBase;
          if (sample.waterDepth > 0 || above < minAbove || above > maxAbove) continue;
          if (sample.slope < minSlope || sample.slope > maxSlope) continue;

          const normal = terrain.getNormalAt(x, z, SCRATCH_NORMAL);
          const facing = computeDownhillValleyFacing(normal, x, z, lake.center.x, lake.center.y);

          // Reward dramatic high ridge overlooks whose downhill drop faces the central lake
          const toLakeX = lake.center.x - x;
          const toLakeZ = lake.center.y - z;
          const toLakeLen = Math.hypot(toLakeX, toLakeZ) || 1;
          const vistaAlign =
            (Math.sin(facing) * toLakeX + Math.cos(facing) * toLakeZ) / toLakeLen;
          const aheadDrop =
            sample.height -
            terrain.getHeightAt(x + Math.sin(facing) * 6.0, z + Math.cos(facing) * 6.0);
          const elevScore = 1 - Math.min(1, Math.abs(above - 22.0) / 14);
          const dropScore = clamp01(aheadDrop / 2.8);
          const score =
            elevScore * 2.2 +
            dropScore * 1.9 +
            (vistaAlign * 0.5 + 0.5) * 1.8 +
            rng.range(0, 0.35);

          candidates.push({ x, y: sample.height, z, facing, score });
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      pickSpacedCandidates(
        candidates,
        existing,
        occupied,
        TARGET_ROOSTS,
        minSpacing,
        'roost',
        ROOST_RADIUS,
      );
    };

    const chosen: HabitatSite[] = [];
    const safeCalderaDist = Math.max(volcano.rimRadius * 2.6, 46);
    evaluateTier(14.0, 34.0, 0.14, 0.48, safeCalderaDist, 40, chosen);
    evaluateTier(14.0, 34.0, 0.05, 0.56, Math.max(volcano.rimRadius * 2.2, 42), 38, chosen);
    if (chosen.length < MIN_ROOSTS) {
      evaluateTier(9.5, 38.0, 0.02, 0.60, Math.max(volcano.rimRadius * 2.0, 38), 28, chosen);
    }
    return chosen;
  }

  private selectNestingSites(
    rng: SeededRandom,
    terrain: TerrainSystem,
    lake: { center: THREE.Vector2; radius: number },
    volcano: VolcanoInfo,
    spawn: THREE.Vector3,
    waterfallAvoid: ReadonlyArray<{ x: number; z: number }>,
    extraExclusions: ReadonlyArray<ExclusionZone>,
    occupied: readonly HabitatSite[],
  ): HabitatSite[] {
    const waterBase = terrain.waterLevel;
    const effectiveWater = Math.max(waterBase, terrain.getEffectiveWaterLevel());
    const limit = WORLD_HALF_SIZE - 22;

    const evaluateTier = (
      minAbove: number,
      maxAbove: number,
      maxSlope: number,
      maxRelief: number,
      minSpacing: number,
      existing: HabitatSite[],
    ): void => {
      if (existing.length >= TARGET_NESTING) return;
      const candidates: CandidatePoint[] = [];
      const step = 12;

      for (let gx = -limit; gx <= limit; gx += step) {
        for (let gz = -limit; gz <= limit; gz += step) {
          const x = gx + rng.range(-4.5, 4.5);
          const z = gz + rng.range(-4.5, 4.5);
          if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
          if (Math.hypot(x - spawn.x, z - spawn.z) < 14) continue;
          if (isInsideExclusions(x, z, NESTING_EXCLUSION_RADIUS, extraExclusions)) continue;
          if (terrain.isInRiverChannel(x, z, 7.5)) continue;
          if (isNearPoints(x, z, waterfallAvoid, 20)) continue;

          const distLake = Math.hypot(x - lake.center.x, z - lake.center.y);
          if (distLake < lake.radius * 0.94) continue;
          const distVol = Math.hypot(x - volcano.x, z - volcano.z);
          if (distVol < Math.max(volcano.rimRadius * 2.5, 46)) continue;

          const sample = terrain.sampleAt(x, z);
          const above = sample.height - waterBase;
          if (sample.waterDepth > 0 || sample.height < effectiveWater + 0.9) continue;
          if (above < minAbove || above > maxAbove) continue;
          if (sample.slope >= maxSlope) continue;

          const relief = measureFootprintRelief(terrain, x, z, 3.8, effectiveWater + 0.45);
          if (!relief.allDry || relief.span > maxRelief) continue;

          const facing = Math.atan2(lake.center.x - x, lake.center.y - z) + rng.range(-0.35, 0.35);
          const flatness = 1 - sample.slope / Math.max(0.05, maxSlope);
          const reliefScore = 1 - relief.span / Math.max(0.2, maxRelief);
          const elevScore = 1 - Math.min(1, Math.abs(above - 5.2) / 9);
          const lakeAccess = 1 - Math.min(1, Math.abs(distLake - (lake.radius + 40)) / 120);
          const score =
            flatness * 2.4 +
            reliefScore * 2.0 +
            elevScore * 1.4 +
            lakeAccess * 1.3 +
            rng.range(0, 0.35);

          candidates.push({ x, y: sample.height, z, facing, score });
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      pickSpacedCandidates(
        candidates,
        existing,
        occupied,
        TARGET_NESTING,
        minSpacing,
        'nesting',
        NESTING_RADIUS,
      );
    };

    const chosen: HabitatSite[] = [];
    evaluateTier(1.5, 13.5, 0.135, 1.15, 34, chosen);
    evaluateTier(1.4, 14.0, 0.14, 1.55, 32, chosen);
    if (chosen.length < MIN_NESTING) {
      evaluateTier(1.0, 18.0, 0.22, 2.2, 24, chosen);
    }
    return chosen;
  }

  // ---------------------------------------------------------------------------
  // Procedural 3D Geometry Generation (Terrain-Conformed & Merged per Material)
  // ---------------------------------------------------------------------------

  private buildAllMeshes(
    rng: SeededRandom,
    terrain: TerrainSystem,
    palette: EraHabitatPalette,
  ): void {
    const shelterRock = new MeshBuilder();
    const shelterFloor = new MeshBuilder();
    const denRock = new MeshBuilder();
    const denFloor = new MeshBuilder();
    const denBones = new MeshBuilder();
    const baskingRock = new MeshBuilder();
    const baskingWood = new MeshBuilder();
    const roostRock = new MeshBuilder();
    const roostTwigs = new MeshBuilder();
    const nestingPad = new MeshBuilder();
    const nestingPebbles = new MeshBuilder();
    const nestingWood = new MeshBuilder();
    const nestingFerns = new MeshBuilder();

    for (let i = 0; i < this.anchors.shelters.length; i += 1) {
      buildRockShelter(
        shelterRock,
        shelterFloor,
        this.anchors.shelters[i],
        terrain,
        palette,
        rng.fork(`shelter-${i}`),
      );
    }

    for (let i = 0; i < this.anchors.dens.length; i += 1) {
      buildPredatorDen(
        denRock,
        denFloor,
        denBones,
        this.anchors.dens[i],
        terrain,
        palette,
        rng.fork(`den-${i}`),
      );
    }

    for (let i = 0; i < this.anchors.basking.length; i += 1) {
      const site = this.anchors.basking[i];
      if (i % 2 === 0) {
        buildBaskingSlab(
          baskingRock,
          site,
          terrain,
          palette,
          rng.fork(`basking-slab-${i}`),
        );
      } else {
        buildBaskingLog(
          baskingWood,
          baskingRock,
          site,
          terrain,
          palette,
          rng.fork(`basking-log-${i}`),
        );
      }
    }

    for (let i = 0; i < this.anchors.roosts.length; i += 1) {
      buildCliffRoost(
        roostRock,
        roostTwigs,
        this.anchors.roosts[i],
        terrain,
        palette,
        rng.fork(`roost-${i}`),
      );
    }

    for (let i = 0; i < this.anchors.nesting.length; i += 1) {
      buildNestingGround(
        nestingPad,
        nestingPebbles,
        nestingWood,
        nestingFerns,
        this.anchors.nesting[i],
        terrain,
        palette,
        rng.fork(`nesting-${i}`),
      );
    }

    this.addBuiltMesh('HabitatShelterRocks', shelterRock, {
      roughness: 0.9,
      metalness: 0.02,
      flatShading: true,
    }, true);

    this.addBuiltMesh('HabitatShelterFloors', shelterFloor, {
      roughness: 0.94,
      metalness: 0.01,
      flatShading: true,
    }, true);

    this.addBuiltMesh('HabitatDenRocks', denRock, {
      roughness: 0.9,
      metalness: 0.03,
      flatShading: true,
    }, true);

    this.addBuiltMesh('HabitatDenFloors', denFloor, {
      roughness: 0.95,
      metalness: 0.01,
      flatShading: true,
    }, true);

    this.addBuiltMesh('HabitatDenBones', denBones, {
      roughness: 0.86,
      metalness: 0.01,
      flatShading: false,
    }, false);

    this.addBuiltMesh('HabitatBaskingStones', baskingRock, {
      roughness: 0.82,
      metalness: 0.03,
      flatShading: true,
    }, true);

    this.addBuiltMesh('HabitatBaskingLogs', baskingWood, {
      roughness: 0.89,
      metalness: 0.01,
      flatShading: false,
    }, false);

    this.addBuiltMesh('HabitatRoostLedges', roostRock, {
      roughness: 0.9,
      metalness: 0.02,
      flatShading: true,
    }, true);

    this.addBuiltMesh('HabitatRoostTwigs', roostTwigs, {
      roughness: 0.91,
      metalness: 0.01,
      flatShading: false,
    }, false);

    this.addBuiltMesh('HabitatNestingClearings', nestingPad, {
      roughness: 0.94,
      metalness: 0.01,
      flatShading: true,
    }, true);

    this.addBuiltMesh('HabitatNestingPebbles', nestingPebbles, {
      roughness: 0.78,
      metalness: 0.03,
      flatShading: false,
    }, false);

    this.addBuiltMesh('HabitatNestingTwigs', nestingWood, {
      roughness: 0.91,
      metalness: 0.01,
      flatShading: false,
    }, false);

    this.addBuiltMesh('HabitatNestingFerns', nestingFerns, {
      roughness: 0.86,
      metalness: 0.01,
      flatShading: false,
      side: THREE.DoubleSide,
    }, false);
  }

  private addBuiltMesh(
    name: string,
    builder: MeshBuilder,
    matOptions: {
      roughness: number;
      metalness: number;
      flatShading: boolean;
      side?: THREE.Side;
    },
    facetedNonIndexed: boolean,
  ): void {
    const geometry = builder.build(facetedNonIndexed);
    if (!geometry) return;

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: matOptions.roughness,
      metalness: matOptions.metalness,
      flatShading: matOptions.flatShading,
      side: matOptions.side ?? THREE.FrontSide,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.receiveShadow = true;

    this.geometries.push(geometry);
    this.materials.push(material);
    this.managedMeshes.push(mesh);
    this.group.add(mesh);
  }
}

// -----------------------------------------------------------------------------
// Category 1: Rock-Overhang Storm Shelter Builder
// -----------------------------------------------------------------------------

function buildRockShelter(
  rockOut: MeshBuilder,
  floorOut: MeshBuilder,
  site: HabitatSite,
  terrain: TerrainSystem,
  palette: EraHabitatPalette,
  rng: SeededRandom,
): void {
  const cosF = Math.cos(site.facing);
  const sinF = Math.sin(site.facing);
  const toWorld = (lx: number, ly: number, lz: number): [number, number, number] => [
    site.x + lx * cosF + lz * sinF,
    site.y + ly,
    site.z - lx * sinF + lz * cosF,
  ];

  const innerHalfW = rng.range(2.85, 3.45); // 5.7..6.9m wide opening
  const innerH = rng.range(3.75, 4.65);     // 3.75..4.65m tall opening
  const shellThick = rng.range(1.25, 1.65);
  const backZ = -rng.range(2.7, 3.3);
  const frontLipZ = rng.range(2.6, 3.35);
  const p1 = rng.range(0, Math.PI * 2);
  const p2 = rng.range(0, Math.PI * 2);

  // 1. Thick layered cantilevered rock arch vault + deeply buried base skirts
  appendRockArchVault(rockOut, {
    toWorld,
    terrain,
    anchorY: site.y,
    innerHalfW,
    innerH,
    shellThick,
    backZ,
    frontLipZ,
    skirtDepth: 2.85,
    cantileverFactor: 1.55,
    primaryColor: palette.shelterRock,
    strataColor: palette.shelterStrata,
    shadowColor: palette.shelterShadow,
    mossColor: palette.shelterMoss,
    mossStrength: 0.45,
    cragAmp: 0.24,
    phaseA: p1,
    phaseB: p2,
  });

  // 2. Dark recessed inner alcove back wall (closes rear of cave cleanly down to -2.8m)
  appendRecessedAlcoveWall(rockOut, {
    toWorld,
    terrain,
    anchorY: site.y,
    halfW: innerHalfW + shellThick * 0.65,
    height: innerH + shellThick * 0.72,
    frontZ: backZ + 0.55,
    backZ: backZ - 1.35,
    skirtDepth: 2.85,
    innerColor: palette.shelterShadow,
    outerColor: palette.shelterRock,
    phase: p2,
  });

  // 3. Flanking stratified buttress boulders anchoring both shoulders into the hillside
  const buttressConfigs: ReadonlyArray<[number, number, number, number, number]> = [
    [-innerHalfW - shellThick * 0.75, -0.4, 1.55, 1.35, 1.75],
    [innerHalfW + shellThick * 0.75, -0.2, 1.6, 1.3, 1.7],
    [-innerHalfW - shellThick * 0.45, backZ - 0.5, 1.85, 1.65, 1.6],
    [innerHalfW + shellThick * 0.45, backZ - 0.6, 1.75, 1.55, 1.65],
  ];
  for (let b = 0; b < buttressConfigs.length; b += 1) {
    const [bx, bz, sx, sy, sz] = buttressConfigs[b];
    const [wx, , wz] = toWorld(bx + rng.range(-0.3, 0.3), 0, bz + rng.range(-0.3, 0.3));
    const groundY = terrain.getHeightAt(wx, wz);
    const baseY = Math.min(site.y - 2.65, groundY - 1.25);
    const topY = Math.max(site.y + sy * rng.range(0.75, 1.15), groundY + sy * 0.7);
    appendGroundedBoulder(rockOut, {
      cx: wx,
      cz: wz,
      baseY,
      topY,
      rx: sx * rng.range(0.88, 1.15),
      rz: sz * rng.range(0.88, 1.15),
      yaw: site.facing + rng.range(-0.8, 0.8),
      baseColor: palette.shelterRock,
      accentColor: palette.shelterStrata,
      mossColor: palette.shelterMoss,
      mossWeight: 0.38,
      cragAmp: 0.16,
      rng: rng.fork(`buttress-${b}`),
    });
  }

  // 4. Flattened earthen/mossy shelter floor pad conforming gently to terrain with buried skirt
  appendFloorPad(floorOut, {
    cx: site.x,
    cz: site.z,
    anchorY: site.y,
    facing: site.facing,
    radiusX: innerHalfW + 0.55,
    radiusZ: 3.6,
    forwardShift: 0.45,
    terrain,
    centerLift: 0.05,
    rimLift: 0.02,
    skirtDepth: 2.65,
    innerColor: palette.shelterFloor,
    outerColor: palette.shelterMoss,
    outerBlend: 0.35,
    phase: p1,
  });
}

// -----------------------------------------------------------------------------
// Category 2: Predator Den Builder
// -----------------------------------------------------------------------------

function buildPredatorDen(
  rockOut: MeshBuilder,
  floorOut: MeshBuilder,
  bonesOut: MeshBuilder,
  site: HabitatSite,
  terrain: TerrainSystem,
  palette: EraHabitatPalette,
  rng: SeededRandom,
): void {
  const cosF = Math.cos(site.facing);
  const sinF = Math.sin(site.facing);
  const toWorld = (lx: number, ly: number, lz: number): [number, number, number] => [
    site.x + lx * cosF + lz * sinF,
    site.y + ly,
    site.z - lx * sinF + lz * cosF,
  ];

  const innerHalfW = rng.range(2.6, 3.15);  // 5.2..6.3m brooding mouth
  const innerH = rng.range(3.25, 3.95);     // lower, moodier cave ceiling
  const shellThick = rng.range(1.45, 1.85); // thick jagged basalt hood
  const backZ = -rng.range(3.8, 4.5);       // deeper recessed lair
  const frontLipZ = rng.range(2.4, 3.1);
  const p1 = rng.range(0, Math.PI * 2);
  const p2 = rng.range(0, Math.PI * 2);

  // 1. Deeper, jagged dark volcanic basalt cave arch with buried -2.85m skirt
  appendRockArchVault(rockOut, {
    toWorld,
    terrain,
    anchorY: site.y,
    innerHalfW,
    innerH,
    shellThick,
    backZ,
    frontLipZ,
    skirtDepth: 2.85,
    cantileverFactor: 1.38,
    primaryColor: palette.denBasalt,
    strataColor: palette.denRidge,
    shadowColor: palette.denInterior,
    mossColor: palette.shelterMoss,
    mossStrength: 0.16,
    cragAmp: 0.32,
    phaseA: p1,
    phaseB: p2,
  });

  // 2. Deep shadowed interior cave backing
  appendRecessedAlcoveWall(rockOut, {
    toWorld,
    terrain,
    anchorY: site.y,
    halfW: innerHalfW + shellThick * 0.72,
    height: innerH + shellThick * 0.78,
    frontZ: backZ + 0.65,
    backZ: backZ - 1.5,
    skirtDepth: 2.85,
    innerColor: palette.denInterior,
    outerColor: palette.denBasalt,
    phase: p1,
  });

  // 3. Flanking jagged basalt boulders framing the den entrance & shoulders
  const flankConfigs: ReadonlyArray<[number, number, number, number, number]> = [
    [-innerHalfW - shellThick * 0.65, 1.3, 1.45, 1.6, 1.35],
    [innerHalfW + shellThick * 0.65, 1.15, 1.5, 1.45, 1.4],
    [-innerHalfW - shellThick * 0.9, -1.2, 1.8, 2.05, 1.75],
    [innerHalfW + shellThick * 0.9, -1.0, 1.75, 1.95, 1.7],
    [-innerHalfW - 0.3, 2.95, 0.95, 0.82, 0.92],
    [innerHalfW + 0.35, 2.8, 1.05, 0.92, 0.98],
  ];
  for (let b = 0; b < flankConfigs.length; b += 1) {
    const [bx, bz, sx, sy, sz] = flankConfigs[b];
    const [wx, , wz] = toWorld(bx + rng.range(-0.25, 0.25), 0, bz + rng.range(-0.25, 0.25));
    const groundY = terrain.getHeightAt(wx, wz);
    const baseY = Math.min(site.y - 2.65, groundY - 1.25);
    const topY = Math.max(site.y + sy * rng.range(0.75, 1.18), groundY + sy * 0.75);
    appendGroundedBoulder(rockOut, {
      cx: wx,
      cz: wz,
      baseY,
      topY,
      rx: sx * rng.range(0.85, 1.18),
      rz: sz * rng.range(0.85, 1.18),
      yaw: site.facing + rng.range(-1.2, 1.2),
      baseColor: palette.denBasalt,
      accentColor: palette.denRidge,
      mossColor: palette.shelterMoss,
      mossWeight: 0.12,
      cragAmp: 0.26,
      rng: rng.fork(`den-boulder-${b}`),
    });
  }

  // 4. Trampled dark earth cave floor & entrance apron
  const sampleDenFloorY = appendFloorPad(floorOut, {
    cx: site.x,
    cz: site.z,
    anchorY: site.y,
    facing: site.facing,
    radiusX: innerHalfW + 0.65,
    radiusZ: 4.3,
    forwardShift: 0.65,
    terrain,
    centerLift: 0.04,
    rimLift: 0.02,
    skirtDepth: 2.65,
    innerColor: palette.denFloor,
    outerColor: palette.denBasalt,
    outerBlend: 0.24,
    phase: p2,
  });

  // 5. Weathered pale ivory-grey bone & rib scatter resting cleanly ON TOP of the floor pad apron
  const boneCount = rng.int(9, 12);
  const sampleBoneGroundY = (px: number, pz: number): number =>
    Math.max(terrain.getHeightAt(px, pz), sampleDenFloorY(px, pz));

  for (let k = 0; k < boneCount; k += 1) {
    // Spread organically across the visible front mouth threshold & outer entrance apron
    const localZ = rng.range(1.45, 5.15);
    const localX = rng.range(-2.85, 2.85);
    const [wx, , wz] = toWorld(localX, 0, localZ);
    const yaw = rng.range(0, Math.PI * 2);
    const kind = k % 3;

    if (kind === 0) {
      appendCurvedRibBone(
        bonesOut,
        wx,
        wz,
        sampleBoneGroundY,
        yaw,
        rng.range(0.95, 1.55),
        palette.boneLight,
        palette.boneShade,
        rng.fork(`rib-${k}`),
      );
    } else if (kind === 1) {
      appendLimbBone(
        bonesOut,
        wx,
        wz,
        sampleBoneGroundY,
        yaw,
        rng.range(0.85, 1.35),
        palette.boneLight,
        palette.boneShade,
        rng.fork(`femur-${k}`),
      );
    } else {
      appendBoneFragment(
        bonesOut,
        wx,
        sampleBoneGroundY(wx, wz) + 0.045,
        wz,
        yaw,
        rng.range(0.32, 0.56),
        palette.boneLight,
        palette.boneShade,
        rng.fork(`frag-${k}`),
      );
    }
  }
}

// -----------------------------------------------------------------------------
// Category 3: Riparian Basking Slabs & Weathered Sunbathing Logs
// -----------------------------------------------------------------------------

function buildBaskingSlab(
  rockOut: MeshBuilder,
  site: HabitatSite,
  terrain: TerrainSystem,
  palette: EraHabitatPalette,
  rng: SeededRandom,
): void {
  const cosF = Math.cos(site.facing);
  const sinF = Math.sin(site.facing);
  const rx = rng.range(1.65, 2.15); // 3.3..4.3m wide river slab
  const rz = rng.range(1.25, 1.65); // 2.5..3.3m deep toward water
  const deckLift = rng.range(0.18, 0.30);
  const segs = 16;
  const p1 = rng.range(0, Math.PI * 2);
  const p2 = rng.range(0, Math.PI * 2);

  // 4 rings: buried shore skirt (-1.35m) -> wet submerged flank -> beveled upper rim -> flat sunlit deck
  const ringRadii = [1.14, 1.05, 0.94, 0.54];
  const ringY = [-1.35, -0.18, deckLift * 0.72, deckLift];
  const ringIndices: number[][] = [];

  for (let r = 0; r < ringRadii.length; r += 1) {
    const row: number[] = [];
    for (let s = 0; s < segs; s += 1) {
      const ang = (s / segs) * Math.PI * 2;
      const wobble =
        1 +
        Math.sin(ang * 2 + p1) * 0.08 +
        Math.cos(ang * 3 + p2) * 0.06 +
        Math.sin(ang * 5 + p1 * 1.4) * 0.035;
      const lx = Math.cos(ang) * rx * ringRadii[r] * wobble;
      const lz = Math.sin(ang) * rz * ringRadii[r] * wobble;

      const wx = site.x + lx * cosF + lz * sinF;
      const wz = site.z - lx * sinF + lz * cosF;
      const localH = terrain.getHeightAt(wx, wz);

      // Gentle ramp sloping down slightly on the waterward (+lz) side for natural haul-out
      const waterTilt = lz > 0 ? -(lz / rz) * 0.14 : 0;
      let wy = site.y + ringY[r] + waterTilt * (r >= 2 ? 1.0 : 0.4);
      if (r === 0) {
        wy = Math.min(site.y - 1.32, localH - 0.85);
      } else if (r >= 2) {
        wy += Math.sin(ang * 3 + p2) * 0.025;
      }

      const wetBlend = clamp01(1 - (wy - terrain.waterLevel) / 0.45);
      SCRATCH_COLOR.copy(palette.baskingStoneDry).lerp(palette.baskingStoneWet, wetBlend * 0.75);
      const shade = r === 0 ? 0.56 : r === 1 ? 0.74 : 0.94 + Math.cos(ang * 2 + p1) * 0.06;
      SCRATCH_COLOR.multiplyScalar(shade);

      row.push(rockOut.addVertex(wx, wy, wz, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b));
    }
    ringIndices.push(row);
  }

  for (let r = 0; r < ringIndices.length - 1; r += 1) {
    const lower = ringIndices[r];
    const upper = ringIndices[r + 1];
    for (let s = 0; s < segs; s += 1) {
      const ns = (s + 1) % segs;
      rockOut.addQuad(lower[s], upper[s], upper[ns], lower[ns]);
    }
  }

  // Flat sunlit top cap
  const topCenterColor = SCRATCH_COLOR.copy(palette.baskingStoneDry).multiplyScalar(0.98);
  const topCenter = rockOut.addVertex(
    site.x,
    site.y + deckLift + 0.02,
    site.z,
    topCenterColor.r,
    topCenterColor.g,
    topCenterColor.b,
  );
  const topRing = ringIndices[ringIndices.length - 1];
  for (let s = 0; s < segs; s += 1) {
    const ns = (s + 1) % segs;
    rockOut.addTriangle(topCenter, topRing[ns], topRing[s]);
  }

  // Buried bottom cap
  const botCenter = rockOut.addVertex(
    site.x,
    site.y - 1.45,
    site.z,
    palette.baskingStoneWet.r * 0.45,
    palette.baskingStoneWet.g * 0.45,
    palette.baskingStoneWet.b * 0.45,
  );
  const botRing = ringIndices[0];
  for (let s = 0; s < segs; s += 1) {
    const ns = (s + 1) % segs;
    rockOut.addTriangle(botCenter, botRing[s], botRing[ns]);
  }

  // 2–3 flanking smooth river stones nestled along the landward edge
  const cobbleCount = rng.int(2, 3);
  for (let c = 0; c < cobbleCount; c += 1) {
    const ang = Math.PI + rng.range(-1.1, 1.1); // landward (-Z) half
    const lx = Math.cos(ang) * (rx + rng.range(0.15, 0.75));
    const lz = Math.sin(ang) * (rz + rng.range(0.15, 0.65));
    const wx = site.x + lx * cosF + lz * sinF;
    const wz = site.z - lx * sinF + lz * cosF;
    const gy = terrain.getHeightAt(wx, wz);
    appendGroundedBoulder(rockOut, {
      cx: wx,
      cz: wz,
      baseY: gy - 0.55,
      topY: gy + rng.range(0.22, 0.42),
      rx: rng.range(0.45, 0.78),
      rz: rng.range(0.38, 0.68),
      yaw: rng.range(0, Math.PI * 2),
      baseColor: palette.baskingStoneDry,
      accentColor: palette.baskingStoneWet,
      mossColor: palette.woodMoss,
      mossWeight: 0.25,
      cragAmp: 0.08,
      rng: rng.fork(`slab-cobble-${c}`),
    });
  }
}

function buildBaskingLog(
  woodOut: MeshBuilder,
  rockOut: MeshBuilder,
  site: HabitatSite,
  terrain: TerrainSystem,
  palette: EraHabitatPalette,
  rng: SeededRandom,
): void {
  // Angle log obliquely toward the water so landward root sits dry and tip dips into shallows
  const yaw = site.facing + rng.range(-0.42, 0.42);
  const dirX = Math.sin(yaw);
  const dirZ = Math.cos(yaw);
  const perpX = Math.cos(yaw);
  const perpZ = -Math.sin(yaw);

  const length = rng.range(4.4, 5.6);
  const baseR = rng.range(0.40, 0.52);
  const tipR = baseR * rng.range(0.56, 0.72);
  const bendAmp = rng.range(-0.34, 0.34);

  const steps = 9;
  const pts: THREE.Vector3[] = [];
  const radii: number[] = [];
  const waterY = terrain.waterLevel;

  for (let j = 0; j <= steps; j += 1) {
    const t = j / steps;
    const s = (t - 0.44) * length; // slightly more of the log extends toward the water (+dir)
    const bend = Math.sin(t * Math.PI) * bendAmp;
    const wx = site.x + dirX * s + perpX * bend;
    const wz = site.z + dirZ * s + perpZ * bend;
    const groundY = terrain.getHeightAt(wx, wz);
    const rad = THREE.MathUtils.lerp(baseR, tipR, t) * (1 + (t < 0.14 ? (0.14 - t) * 1.4 : 0));

    // Rest solidly into the wet bank; waterward tip stays half-submerged at waterline
    const bankY = groundY + rad * 0.46;
    const halfSubmergedY = Math.max(groundY + rad * 0.32, Math.min(bankY, waterY - rad * 0.08));
    const wy = t > 0.65 && groundY < waterY - 0.05 ? halfSubmergedY : bankY;

    pts.push(new THREE.Vector3(wx, wy, wz));
    radii.push(rad);
  }

  appendOrganicTube(woodOut, pts, radii, 9, (t, angle, _pos, outColor) => {
    const topMask = Math.max(0, Math.sin(angle));
    const wetMask = smoothstep(0.45, 0.92, t);
    outColor
      .copy(palette.woodDry)
      .lerp(palette.woodWet, clamp01(wetMask * 0.75 + (1 - topMask) * 0.45));
    const mossMask = topMask * (1 - wetMask * 0.55) * (0.5 + 0.5 * Math.sin(t * 9.5 + angle * 2));
    outColor.lerp(palette.woodMoss, clamp01(mossMask * 0.55));
    outColor.multiplyScalar(0.76 + topMask * 0.3);
  });

  // 2 broken weathered branch stubs jutting organically from the trunk
  for (let b = 0; b < 2; b += 1) {
    const anchorIdx = b === 0 ? 3 : 6;
    const origin = pts[anchorIdx];
    const side = b === 0 ? 1 : -1;
    const stubLen = rng.range(0.65, 1.15);
    const stubPts = [
      origin.clone().add(new THREE.Vector3(0, radii[anchorIdx] * 0.2, 0)),
      origin.clone().add(
        new THREE.Vector3(
          (perpX * side * 0.72 + dirX * 0.42) * stubLen * 0.55,
          stubLen * 0.42,
          (perpZ * side * 0.72 + dirZ * 0.42) * stubLen * 0.55,
        ),
      ),
      origin.clone().add(
        new THREE.Vector3(
          (perpX * side * 0.85 + dirX * 0.52) * stubLen,
          stubLen * 0.62,
          (perpZ * side * 0.85 + dirZ * 0.52) * stubLen,
        ),
      ),
    ];
    const stubRadii = [radii[anchorIdx] * 0.44, radii[anchorIdx] * 0.28, radii[anchorIdx] * 0.16];
    appendOrganicTube(woodOut, stubPts, stubRadii, 6, (_t, angle, _pos, outColor) => {
      const top = Math.max(0, Math.sin(angle));
      outColor.copy(palette.woodDry).lerp(palette.woodWet, (1 - top) * 0.45).multiplyScalar(0.84 + top * 0.22);
    });
  }

  // 2 half-buried river stones wedging the log cleanly onto the bank
  for (let s = 0; s < 2; s += 1) {
    const side = s === 0 ? 1 : -1;
    const idx = s === 0 ? 2 : 5;
    const anchor = pts[idx];
    const sx = anchor.x + perpX * side * (radii[idx] + 0.34);
    const sz = anchor.z + perpZ * side * (radii[idx] + 0.34);
    const gy = terrain.getHeightAt(sx, sz);
    appendGroundedBoulder(rockOut, {
      cx: sx,
      cz: sz,
      baseY: gy - 0.55,
      topY: gy + rng.range(0.18, 0.34),
      rx: rng.range(0.36, 0.58),
      rz: rng.range(0.32, 0.52),
      yaw: rng.range(0, Math.PI * 2),
      baseColor: palette.baskingStoneDry,
      accentColor: palette.baskingStoneWet,
      mossColor: palette.woodMoss,
      mossWeight: 0.35,
      cragAmp: 0.1,
      rng: rng.fork(`log-stone-${s}`),
    });
  }
}

// -----------------------------------------------------------------------------
// Category 4: Pterosaur Cliff-Ledge Stick Roost Builder
// -----------------------------------------------------------------------------

function buildCliffRoost(
  rockOut: MeshBuilder,
  twigOut: MeshBuilder,
  site: HabitatSite,
  terrain: TerrainSystem,
  palette: EraHabitatPalette,
  rng: SeededRandom,
): void {
  const cosF = Math.cos(site.facing);
  const sinF = Math.sin(site.facing);
  const toWorld = (lx: number, ly: number, lz: number): [number, number, number] => [
    site.x + lx * cosF + lz * sinF,
    site.y + ly,
    site.z - lx * sinF + lz * cosF,
  ];

  const rx = rng.range(2.05, 2.55);
  const rz = rng.range(1.85, 2.35);
  const segs = 16;
  const p1 = rng.range(0, Math.PI * 2);
  const p2 = rng.range(0, Math.PI * 2);

  // 1. Protruding cantilevered dark cliff rock shelf embedded >= 2.5m deep into cliff/slope
  const ringDefs: ReadonlyArray<{ rScale: number; yOff: number; zShift: number }> = [
    { rScale: 0.68, yOff: -2.6, zShift: -0.95 },
    { rScale: 0.84, yOff: -1.35, zShift: -0.45 },
    { rScale: 1.06, yOff: -0.34, zShift: 0.28 },
    { rScale: 1.0, yOff: 0.16, zShift: 0.22 },
    { rScale: 0.56, yOff: 0.14, zShift: 0.08 },
  ];

  const ringIndices: number[][] = [];
  for (let r = 0; r < ringDefs.length; r += 1) {
    const def = ringDefs[r];
    const row: number[] = [];
    for (let s = 0; s < segs; s += 1) {
      const ang = (s / segs) * Math.PI * 2;
      const crag =
        1 +
        Math.sin(ang * 2 + p1) * 0.09 +
        Math.cos(ang * 3 + p2) * 0.075 +
        Math.sin(ang * 5 + p1 + r * 0.7) * 0.05;
      const lx = Math.cos(ang) * rx * def.rScale * crag;
      const lz = Math.sin(ang) * rz * def.rScale * crag + def.zShift;
      const [wx, baseWy, wz] = toWorld(lx, def.yOff, lz);
      const localH = terrain.getHeightAt(wx, wz);

      let wy = baseWy + Math.cos(ang * 4 + p2) * (r === 2 || r === 3 ? 0.08 : 0.04);
      if (r === 0) {
        wy = Math.min(site.y - 2.55, localH - 1.2);
      }

      // Pale weathered guano dusting softly along the protruding front perch lip (lz > 0.45)
      const guanoMask =
        r >= 2 && lz > 0.35
          ? clamp01(((lz - 0.35) / (rz * 0.85)) * (r === 3 ? 0.58 : r === 4 ? 0.36 : 0.24))
          : 0;
      const shade = r === 0 ? 0.46 : r === 1 ? 0.62 : r === 2 ? 0.78 : 0.96;
      SCRATCH_COLOR.copy(palette.roostRock)
        .lerp(palette.roostGuano, guanoMask)
        .multiplyScalar(shade);

      row.push(rockOut.addVertex(wx, wy, wz, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b));
    }
    ringIndices.push(row);
  }

  for (let r = 0; r < ringIndices.length - 1; r += 1) {
    const lower = ringIndices[r];
    const upper = ringIndices[r + 1];
    for (let s = 0; s < segs; s += 1) {
      const ns = (s + 1) % segs;
      rockOut.addQuad(lower[s], upper[s], upper[ns], lower[ns]);
    }
  }

  // Top perch cap
  const [tcx, tcy, tcz] = toWorld(0, 0.12, 0.08);
  const topCenter = rockOut.addVertex(
    tcx,
    tcy,
    tcz,
    palette.roostRock.r * 0.88,
    palette.roostRock.g * 0.88,
    palette.roostRock.b * 0.88,
  );
  const topRing = ringIndices[ringIndices.length - 1];
  for (let s = 0; s < segs; s += 1) {
    const ns = (s + 1) % segs;
    rockOut.addTriangle(topCenter, topRing[ns], topRing[s]);
  }

  // Buried bottom cap
  const [bcx, bcy, bcz] = toWorld(0, -2.75, -0.95);
  const botCenter = rockOut.addVertex(
    bcx,
    bcy,
    bcz,
    palette.roostRock.r * 0.4,
    palette.roostRock.g * 0.4,
    palette.roostRock.b * 0.4,
  );
  const botRing = ringIndices[0];
  for (let s = 0; s < segs; s += 1) {
    const ns = (s + 1) % segs;
    rockOut.addTriangle(botCenter, botRing[s], botRing[ns]);
  }

  // 2. Woven ring of weathered branches & twigs perched cleanly on the rock shelf
  const twigCount = rng.int(18, 22);
  const nestRingR = rng.range(1.18, 1.52);
  for (let tIdx = 0; tIdx < twigCount; tIdx += 1) {
    const baseAng = (tIdx / twigCount) * Math.PI * 2 + rng.range(-0.14, 0.14);
    const layer = tIdx % 3;
    const rad = nestRingR + rng.range(-0.22, 0.24) + layer * 0.06;
    const chordLen = rng.range(1.05, 1.75);
    const tanAng = baseAng + Math.PI * 0.5 + rng.range(-0.24, 0.24);
    const midY = 0.18 + layer * 0.075 + rng.range(-0.02, 0.04);

    const cx = Math.cos(baseAng) * rad;
    const cz = Math.sin(baseAng) * rad + 0.12;
    const dx = Math.cos(tanAng) * (chordLen * 0.5);
    const dz = Math.sin(tanAng) * (chordLen * 0.5);

    const pStart = toWorld(cx - dx, midY - 0.03, cz - dz);
    const pMid = toWorld(
      cx + Math.cos(baseAng) * 0.08,
      midY + rng.range(0.03, 0.08),
      cz + Math.sin(baseAng) * 0.08,
    );
    const pEnd = toWorld(cx + dx, midY + rng.range(-0.02, 0.06), cz + dz);

    const branchR = rng.range(0.036, 0.068);
    const isDusted = cz > 0.4 && layer === 2;
    appendOrganicTube(
      twigOut,
      [
        new THREE.Vector3(pStart[0], pStart[1], pStart[2]),
        new THREE.Vector3(pMid[0], pMid[1], pMid[2]),
        new THREE.Vector3(pEnd[0], pEnd[1], pEnd[2]),
      ],
      [branchR, branchR * 0.85, branchR * 0.52],
      6,
      (_t, angle, _pos, outColor) => {
        const top = Math.max(0, Math.sin(angle));
        outColor.copy(palette.woodDry).lerp(palette.woodWet, (1 - top) * 0.42);
        if (isDusted) {
          outColor.lerp(palette.roostGuano, top * 0.28);
        }
        outColor.multiplyScalar(0.8 + top * 0.24);
      },
    );
  }
}

// -----------------------------------------------------------------------------
// Category 5: Sunlit Nesting Ground Builder
// -----------------------------------------------------------------------------

function buildNestingGround(
  padOut: MeshBuilder,
  pebbleOut: MeshBuilder,
  woodOut: MeshBuilder,
  fernOut: MeshBuilder,
  site: HabitatSite,
  terrain: TerrainSystem,
  palette: EraHabitatPalette,
  rng: SeededRandom,
): void {
  const outerR = rng.range(3.35, 3.8);
  const segs = 24;
  const p1 = rng.range(0, Math.PI * 2);
  const p2 = rng.range(0, Math.PI * 2);

  // 1. Subtle terrain-hugging flattened sandy/leaf-litter clearing ring
  // Center (r <= 2.2m) hugs terrain at +0.024m so NestRenderer clutches sit flush on top,
  // while the outer edge feathers gently flush into surrounding ground with zero hard step!
  const ringSpecs: ReadonlyArray<{ frac: number; lift: number }> = [
    { frac: 0.34, lift: 0.024 },
    { frac: 0.64, lift: 0.022 },
    { frac: 0.86, lift: 0.008 },
    { frac: 1.08, lift: -0.14 },
  ];

  const ringIndices: number[][] = [];
  for (let r = 0; r < ringSpecs.length; r += 1) {
    const spec = ringSpecs[r];
    const row: number[] = [];
    for (let s = 0; s < segs; s += 1) {
      const ang = (s / segs) * Math.PI * 2;
      const wobble = 1 + Math.sin(ang * 3 + p1) * 0.08 + Math.cos(ang * 5 + p2) * 0.055;
      const dist = outerR * spec.frac * wobble;
      const wx = site.x + Math.cos(ang) * dist;
      const wz = site.z + Math.sin(ang) * dist;
      const localH = terrain.getHeightAt(wx, wz);
      const wy = localH + spec.lift + (r === 2 ? Math.sin(ang * 7 + p1) * 0.008 : 0);

      if (r <= 1) {
        SCRATCH_COLOR.copy(palette.nestingCenter).lerp(palette.nestingRim, r * 0.36);
      } else if (r === 2) {
        SCRATCH_COLOR.copy(palette.nestingRim).lerp(
          palette.nestingMoss,
          0.45 + 0.25 * Math.sin(ang * 4 + p2),
        );
      } else {
        SCRATCH_COLOR.copy(palette.nestingMoss).multiplyScalar(0.86);
      }
      SCRATCH_COLOR.multiplyScalar(0.93 + Math.cos(ang * 3 + p1) * 0.06);

      row.push(padOut.addVertex(wx, wy, wz, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b));
    }
    ringIndices.push(row);
  }

  // Center vertex (terrain-hugging flat core)
  const centerIdx = padOut.addVertex(
    site.x,
    site.y + 0.025,
    site.z,
    palette.nestingCenter.r,
    palette.nestingCenter.g,
    palette.nestingCenter.b,
  );
  const innerRing = ringIndices[0];
  for (let s = 0; s < segs; s += 1) {
    const ns = (s + 1) % segs;
    // Notice (a, b, c) with radial outward T_r and +ang T_s gives +Y normal!
    padOut.addTriangle(centerIdx, innerRing[ns], innerRing[s]);
  }

  for (let r = 0; r < ringIndices.length - 1; r += 1) {
    const inner = ringIndices[r];
    const outer = ringIndices[r + 1];
    for (let s = 0; s < segs; s += 1) {
      const ns = (s + 1) % segs;
      // Outward radial T_r × +ang T_s: (inner[s], inner[ns], outer[s]) has +Y upward normal!
      padOut.addQuad(inner[s], inner[ns], outer[ns], outer[s]);
    }
  }

  // 2. Scattered small river pebbles around the outer perimeter (leaving center open for nests)
  const pebbleCount = rng.int(15, 21);
  for (let p = 0; p < pebbleCount; p += 1) {
    const ang = (p / pebbleCount) * Math.PI * 2 + rng.range(-0.18, 0.18);
    const dist = rng.range(outerR * 0.58, outerR * 0.96);
    const wx = site.x + Math.cos(ang) * dist;
    const wz = site.z + Math.sin(ang) * dist;
    const gy = terrain.getHeightAt(wx, wz);
    const pr = rng.range(0.11, 0.25);
    const color = SCRATCH_COLOR.copy(palette.pebbleDark).lerp(
      palette.pebbleLight,
      rng.range(0.15, 0.9),
    );
    appendSmoothPebble(
      pebbleOut,
      wx,
      gy + pr * 0.16,
      wz,
      pr * rng.range(0.9, 1.35),
      pr * rng.range(0.45, 0.68),
      pr * rng.range(0.85, 1.25),
      rng.range(0, Math.PI * 2),
      color,
    );
  }

  // 3. Low weathered perimeter twigs framing the clearing ring
  const twigCount = rng.int(10, 14);
  for (let t = 0; t < twigCount; t += 1) {
    const ang = (t / twigCount) * Math.PI * 2 + rng.range(-0.22, 0.22);
    const dist = rng.range(outerR * 0.72, outerR * 1.02);
    const tanAng = ang + Math.PI * 0.5 + rng.range(-0.35, 0.35);
    const halfLen = rng.range(0.32, 0.62);
    const cx = site.x + Math.cos(ang) * dist;
    const cz = site.z + Math.sin(ang) * dist;
    const dx = Math.cos(tanAng) * halfLen;
    const dz = Math.sin(tanAng) * halfLen;

    const x0 = cx - dx;
    const z0 = cz - dz;
    const x2 = cx + dx;
    const z2 = cz + dz;
    const rad = rng.range(0.024, 0.042);

    appendOrganicTube(
      woodOut,
      [
        new THREE.Vector3(x0, terrain.getHeightAt(x0, z0) + rad * 0.55, z0),
        new THREE.Vector3(cx, terrain.getHeightAt(cx, cz) + rad * 0.85, cz),
        new THREE.Vector3(x2, terrain.getHeightAt(x2, z2) + rad * 0.55, z2),
      ],
      [rad, rad * 0.82, rad * 0.48],
      5,
      (_u, a, _pos, outColor) => {
        const top = Math.max(0, Math.sin(a));
        outColor
          .copy(palette.woodDry)
          .lerp(palette.woodWet, (1 - top) * 0.45)
          .multiplyScalar(0.82 + top * 0.22);
      },
    );
  }

  // 4. Low perimeter ground-fern tufts around the clearing boundary
  const clumpCount = rng.int(6, 9);
  for (let f = 0; f < clumpCount; f += 1) {
    const ang = (f / clumpCount) * Math.PI * 2 + rng.range(-0.26, 0.26);
    const dist = rng.range(outerR * 0.82, outerR * 1.08);
    const wx = site.x + Math.cos(ang) * dist;
    const wz = site.z + Math.sin(ang) * dist;
    const gy = terrain.getHeightAt(wx, wz);
    appendLowFernTuft(
      fernOut,
      wx,
      gy,
      wz,
      rng.range(0.45, 0.78),
      palette.fernBase,
      palette.fernTip,
      rng.fork(`nest-fern-${f}`),
    );
  }
}

// -----------------------------------------------------------------------------
// Reusable Grounded 3D Primitive Builders (Strict Non-Degenerate Topology)
// -----------------------------------------------------------------------------

interface RockArchVaultOptions {
  toWorld: (lx: number, ly: number, lz: number) => [number, number, number];
  terrain: TerrainSystem;
  anchorY: number;
  innerHalfW: number;
  innerH: number;
  shellThick: number;
  backZ: number;
  frontLipZ: number;
  skirtDepth: number;
  cantileverFactor: number;
  primaryColor: THREE.Color;
  strataColor: THREE.Color;
  shadowColor: THREE.Color;
  mossColor: THREE.Color;
  mossStrength: number;
  cragAmp: number;
  phaseA: number;
  phaseB: number;
}

function appendRockArchVault(out: MeshBuilder, opts: RockArchVaultOptions): void {
  const archSegs = 12;
  const depthSegs = 6;
  const outerGrid: number[][] = [];
  const innerGrid: number[][] = [];

  for (let d = 0; d <= depthSegs; d += 1) {
    const u = d / depthSegs; // 0 = back, 1 = cantilevered front lip
    const outerRow: number[] = [];
    const innerRow: number[] = [];

    for (let s = 0; s <= archSegs; s += 1) {
      const v = s / archSegs; // 0 = right foot, 0.5 = crown, 1 = left foot
      const theta = v * Math.PI;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const archCrownMask = Math.pow(sinT, 1.35);

      // Cantilever: upper roof extends further forward than the side support pillars
      const zSpanFront = THREE.MathUtils.lerp(
        opts.frontLipZ * 0.42,
        opts.frontLipZ * opts.cantileverFactor * 0.72,
        archCrownMask,
      );
      const baseZ = THREE.MathUtils.lerp(opts.backZ, zSpanFront, u);

      // Slight organic taper & stratified geological rock facets
      const taper = 1 - u * 0.06;
      const strataWave = Math.sin(sinT * opts.innerH * 3.4 + opts.phaseA + u * 1.3) * opts.cragAmp;
      const cragNoise =
        (Math.cos(theta * 3.0 + opts.phaseB + u * 2.4) * 0.55 +
          Math.sin(theta * 5.0 - opts.phaseA + u * 3.2) * 0.45) *
        opts.cragAmp;

      // Inner alcove surface (smooth vaulted ceiling, recessed into shadow)
      const inX = cosT * (opts.innerHalfW * taper) + cragNoise * 0.25;
      const inYRaw = sinT * (opts.innerH * (1 - u * 0.04)) + cragNoise * 0.18;
      const inZ = baseZ;
      const [iwx, , iwz] = opts.toWorld(inX, 0, inZ);
      const inTerrainY = opts.terrain.getHeightAt(iwx, iwz);
      const isFoot = s === 0 || s === archSegs;
      const inY = isFoot
        ? Math.min(opts.anchorY - opts.skirtDepth, inTerrainY - 1.2)
        : opts.anchorY + inYRaw;

      // Shade interior roof dark in the back, warmer near the sunlit mouth
      const depthAO = THREE.MathUtils.lerp(0.45, 0.88, u);
      SCRATCH_COLOR.copy(opts.shadowColor)
        .lerp(opts.primaryColor, u * 0.52)
        .multiplyScalar(depthAO + (s === 0 || s === archSegs ? 0 : 0.1));
      innerRow.push(
        out.addVertex(iwx, inY, iwz, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b),
      );

      // Outer rock shell (thicker layered strata + craggy brow + mossy crown)
      const localThick =
        opts.shellThick *
        (1.08 - u * 0.22 * archCrownMask) *
        (0.92 + 0.16 * Math.abs(cosT));
      const outX = cosT * (opts.innerHalfW * taper + localThick) + strataWave + cragNoise;
      const outYRaw =
        sinT * (opts.innerH + localThick * 0.96) +
        (archCrownMask > 0.5 ? strataWave * 0.4 : 0) +
        cragNoise * 0.65;
      const outZ = baseZ + (u === 1 ? archCrownMask * 0.32 : u === 0 ? -0.25 : 0);
      const [owx, , owz] = opts.toWorld(outX, 0, outZ);
      const outTerrainY = opts.terrain.getHeightAt(owx, owz);
      const outY = isFoot
        ? Math.min(opts.anchorY - opts.skirtDepth, outTerrainY - 1.2)
        : opts.anchorY + outYRaw;

      const strataBand = clamp01(0.5 + 0.5 * Math.sin(outYRaw * 2.9 + opts.phaseA));
      const topMoss = clamp01((archCrownMask - 0.58) / 0.42) * opts.mossStrength;
      const footShade = isFoot ? 0.72 : 0.88 + archCrownMask * 0.24;
      SCRATCH_COLOR.copy(opts.primaryColor)
        .lerp(opts.strataColor, strataBand * 0.58)
        .lerp(opts.mossColor, topMoss)
        .multiplyScalar(footShade);
      outerRow.push(
        out.addVertex(owx, outY, owz, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b),
      );
    }

    outerGrid.push(outerRow);
    innerGrid.push(innerRow);
  }

  // Stitch outer shell (outward normals) and inner vault soffit (inward-facing normals)
  for (let d = 0; d < depthSegs; d += 1) {
    for (let s = 0; s < archSegs; s += 1) {
      // Outer shell: (a, b, c) where b = s+1, c = d+1 -> outward normal!
      out.addQuad(
        outerGrid[d][s],
        outerGrid[d][s + 1],
        outerGrid[d + 1][s + 1],
        outerGrid[d + 1][s],
      );
      // Inner soffit: reverse winding -> faces inward into cave opening!
      out.addQuad(
        innerGrid[d][s],
        innerGrid[d + 1][s],
        innerGrid[d + 1][s + 1],
        innerGrid[d][s + 1],
      );
    }
  }

  // Front arch brow rim (d = depthSegs, outward +Z normal)
  const frontOut = outerGrid[depthSegs];
  const frontIn = innerGrid[depthSegs];
  for (let s = 0; s < archSegs; s += 1) {
    out.addQuad(frontOut[s], frontOut[s + 1], frontIn[s + 1], frontIn[s]);
  }

  // Back arch cap rim (d = 0, outward -Z normal)
  const backOut = outerGrid[0];
  const backIn = innerGrid[0];
  for (let s = 0; s < archSegs; s += 1) {
    out.addQuad(backOut[s], backIn[s], backIn[s + 1], backOut[s + 1]);
  }

  // Close buried foot soles (s = 0 right foot, s = archSegs left foot) for watertight geometry
  for (let d = 0; d < depthSegs; d += 1) {
    out.addQuad(outerGrid[d][0], outerGrid[d + 1][0], innerGrid[d + 1][0], innerGrid[d][0]);
    out.addQuad(
      outerGrid[d][archSegs],
      innerGrid[d][archSegs],
      innerGrid[d + 1][archSegs],
      outerGrid[d + 1][archSegs],
    );
  }
}

interface RecessedAlcoveOptions {
  toWorld: (lx: number, ly: number, lz: number) => [number, number, number];
  terrain: TerrainSystem;
  anchorY: number;
  halfW: number;
  height: number;
  frontZ: number;
  backZ: number;
  skirtDepth: number;
  innerColor: THREE.Color;
  outerColor: THREE.Color;
  phase: number;
}

function appendRecessedAlcoveWall(out: MeshBuilder, opts: RecessedAlcoveOptions): void {
  const cols = 6;
  const rows = 4;
  const frontGrid: number[][] = [];
  const backGrid: number[][] = [];

  for (let r = 0; r <= rows; r += 1) {
    const v = r / rows; // 0 = buried bottom, 1 = top embedded in roof
    const fRow: number[] = [];
    const bRow: number[] = [];

    for (let c = 0; c <= cols; c += 1) {
      const u = (c / cols) * 2 - 1; // -1..+1 across width
      const archCap = Math.sqrt(Math.max(0.08, 1 - u * u * 0.65));
      const lx = u * opts.halfW;
      const lyLocal = v === 0 ? -opts.skirtDepth : THREE.MathUtils.lerp(-0.4, opts.height * archCap, v);

      // Concave cave bowl curving deeper in the center (-u^2)
      const concavity = (1 - u * u) * 0.85;
      const crag = Math.sin(u * 4.5 + v * 5.2 + opts.phase) * 0.18;
      const fz = opts.frontZ - concavity + crag;
      const bz = opts.backZ - concavity * 0.4 + crag * 0.5;

      const [fwx, , fwz] = opts.toWorld(lx, 0, fz);
      const [bwx, , bwz] = opts.toWorld(lx, 0, bz);
      const fTerrain = opts.terrain.getHeightAt(fwx, fwz);
      const bTerrain = opts.terrain.getHeightAt(bwx, bwz);

      const fwy = v === 0 ? Math.min(opts.anchorY - opts.skirtDepth, fTerrain - 1.2) : opts.anchorY + lyLocal;
      const bwy = v === 0 ? Math.min(opts.anchorY - opts.skirtDepth, bTerrain - 1.2) : opts.anchorY + lyLocal;

      const caveShade = 0.42 + v * 0.25 + Math.abs(u) * 0.15;
      SCRATCH_COLOR.copy(opts.innerColor).multiplyScalar(caveShade);
      fRow.push(out.addVertex(fwx, fwy, fwz, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b));

      SCRATCH_COLOR.copy(opts.outerColor).multiplyScalar(0.62 + v * 0.28);
      bRow.push(out.addVertex(bwx, bwy, bwz, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b));
    }

    frontGrid.push(fRow);
    backGrid.push(bRow);
  }

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      // Front face (facing +Z into the cave mouth): (c, r) -> (c+1, r) -> (c+1, r+1) -> (c, r+1)
      out.addQuad(
        frontGrid[r][c],
        frontGrid[r][c + 1],
        frontGrid[r + 1][c + 1],
        frontGrid[r + 1][c],
      );
      // Back face (facing -Z outward hillside): reverse winding
      out.addQuad(
        backGrid[r][c],
        backGrid[r + 1][c],
        backGrid[r + 1][c + 1],
        backGrid[r][c + 1],
      );
    }
  }

  // Cap top, bottom, left, right edges for a closed rock slab
  for (let c = 0; c < cols; c += 1) {
    out.addQuad(frontGrid[rows][c], frontGrid[rows][c + 1], backGrid[rows][c + 1], backGrid[rows][c]);
    out.addQuad(frontGrid[0][c], backGrid[0][c], backGrid[0][c + 1], frontGrid[0][c + 1]);
  }
  for (let r = 0; r < rows; r += 1) {
    out.addQuad(backGrid[r][0], frontGrid[r][0], frontGrid[r + 1][0], backGrid[r + 1][0]);
    out.addQuad(frontGrid[r][cols], backGrid[r][cols], backGrid[r + 1][cols], frontGrid[r + 1][cols]);
  }
}

interface GroundedBoulderOptions {
  cx: number;
  cz: number;
  baseY: number;
  topY: number;
  rx: number;
  rz: number;
  yaw: number;
  baseColor: THREE.Color;
  accentColor: THREE.Color;
  mossColor: THREE.Color;
  mossWeight: number;
  cragAmp: number;
  rng: SeededRandom;
}

function appendGroundedBoulder(out: MeshBuilder, opts: GroundedBoulderOptions): void {
  const segs = 8;
  const p1 = opts.rng.range(0, Math.PI * 2);
  const p2 = opts.rng.range(0, Math.PI * 2);
  const cosY = Math.cos(opts.yaw);
  const sinY = Math.sin(opts.yaw);
  const spanY = Math.max(0.35, opts.topY - opts.baseY);

  const ringFracs: ReadonlyArray<[number, number]> = [
    [0.0, 1.08],
    [0.52, 1.02],
    [0.84, 0.78],
  ];
  const rings: number[][] = [];

  for (let r = 0; r < ringFracs.length; r += 1) {
    const [yFrac, rScale] = ringFracs[r];
    const row: number[] = [];
    for (let s = 0; s < segs; s += 1) {
      const ang = (s / segs) * Math.PI * 2;
      const crag =
        1 +
        Math.sin(ang * 2 + p1 + r) * opts.cragAmp +
        Math.cos(ang * 3 + p2 - r * 0.7) * opts.cragAmp * 0.75;
      const lx = Math.cos(ang) * opts.rx * rScale * crag;
      const lz = Math.sin(ang) * opts.rz * rScale * crag;
      const wx = opts.cx + lx * cosY + lz * sinY;
      const wz = opts.cz - lx * sinY + lz * cosY;
      const wy = opts.baseY + spanY * yFrac + Math.sin(ang * 3 + p1) * spanY * 0.04;

      const shade = 0.66 + yFrac * 0.4;
      SCRATCH_COLOR.copy(opts.baseColor)
        .lerp(opts.accentColor, clamp01(0.5 + 0.5 * Math.cos(ang * 2 + p2)) * 0.52)
        .lerp(opts.mossColor, yFrac > 0.7 ? opts.mossWeight : 0)
        .multiplyScalar(shade);
      row.push(out.addVertex(wx, wy, wz, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b));
    }
    rings.push(row);
  }

  for (let r = 0; r < rings.length - 1; r += 1) {
    for (let s = 0; s < segs; s += 1) {
      const ns = (s + 1) % segs;
      out.addQuad(rings[r][s], rings[r + 1][s], rings[r + 1][ns], rings[r][ns]);
    }
  }

  const topColor = SCRATCH_COLOR.copy(opts.baseColor)
    .lerp(opts.mossColor, opts.mossWeight * 1.15)
    .multiplyScalar(0.98);
  const topCenter = out.addVertex(
    opts.cx,
    opts.topY,
    opts.cz,
    topColor.r,
    topColor.g,
    topColor.b,
  );
  const topRing = rings[rings.length - 1];
  for (let s = 0; s < segs; s += 1) {
    const ns = (s + 1) % segs;
    out.addTriangle(topCenter, topRing[ns], topRing[s]);
  }

  const botCenter = out.addVertex(
    opts.cx,
    opts.baseY - 0.12,
    opts.cz,
    opts.baseColor.r * 0.42,
    opts.baseColor.g * 0.42,
    opts.baseColor.b * 0.42,
  );
  const botRing = rings[0];
  for (let s = 0; s < segs; s += 1) {
    const ns = (s + 1) % segs;
    out.addTriangle(botCenter, botRing[s], botRing[ns]);
  }
}

interface FloorPadOptions {
  cx: number;
  cz: number;
  anchorY: number;
  facing: number;
  radiusX: number;
  radiusZ: number;
  forwardShift: number;
  terrain: TerrainSystem;
  centerLift: number;
  rimLift: number;
  skirtDepth: number;
  innerColor: THREE.Color;
  outerColor: THREE.Color;
  outerBlend: number;
  phase: number;
}

function appendFloorPad(
  out: MeshBuilder,
  opts: FloorPadOptions,
): (wx: number, wz: number) => number {
  const cosF = Math.cos(opts.facing);
  const sinF = Math.sin(opts.facing);
  const segs = 18;
  const ringSpecs: ReadonlyArray<{ frac: number; lift: number; bury: boolean }> = [
    { frac: 0.45, lift: opts.centerLift, bury: false },
    { frac: 0.84, lift: opts.rimLift, bury: false },
    { frac: 1.08, lift: -opts.skirtDepth, bury: true },
  ];

  const rings: number[][] = [];
  const ringPos: Array<Array<[number, number, number]>> = [];
  for (let r = 0; r < ringSpecs.length; r += 1) {
    const spec = ringSpecs[r];
    const row: number[] = [];
    const posRow: Array<[number, number, number]> = [];
    for (let s = 0; s < segs; s += 1) {
      const ang = (s / segs) * Math.PI * 2;
      const wobble = 1 + Math.sin(ang * 3 + opts.phase) * 0.06;
      const lx = Math.cos(ang) * opts.radiusX * spec.frac * wobble;
      const lz = Math.sin(ang) * opts.radiusZ * spec.frac * wobble + opts.forwardShift;
      const wx = opts.cx + lx * cosF + lz * sinF;
      const wz = opts.cz - lx * sinF + lz * cosF;
      const localH = opts.terrain.getHeightAt(wx, wz);

      // Blend gently between flat shelter floor near anchorY and local terrain on outer apron
      const flatRefY = THREE.MathUtils.lerp(opts.anchorY, localH, r === 0 ? 0.55 : 0.78);
      const wy = spec.bury
        ? Math.min(opts.anchorY - opts.skirtDepth, localH - 1.15)
        : Math.max(localH + 0.025, flatRefY + spec.lift);

      SCRATCH_COLOR.copy(opts.innerColor)
        .lerp(opts.outerColor, r >= 1 ? opts.outerBlend : 0)
        .multiplyScalar(spec.bury ? 0.65 : 0.9 + Math.cos(ang * 2 + opts.phase) * 0.08);
      row.push(out.addVertex(wx, wy, wz, SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b));
      posRow.push([wx, wy, wz]);
    }
    rings.push(row);
    ringPos.push(posRow);
  }

  const centerX = opts.cx + opts.forwardShift * sinF;
  const centerZ = opts.cz + opts.forwardShift * cosF;
  const centerY = Math.max(opts.anchorY, opts.terrain.getHeightAt(centerX, centerZ)) + opts.centerLift;
  const centerPos: [number, number, number] = [centerX, centerY, centerZ];
  const centerIdx = out.addVertex(
    centerX,
    centerY,
    centerZ,
    opts.innerColor.r * 0.92,
    opts.innerColor.g * 0.92,
    opts.innerColor.b * 0.92,
  );

  // Store exact rendered triangles so scatter props (like predator den bones) sit cleanly on top
  const surfaceTris: Array<[[number, number, number], [number, number, number], [number, number, number]]> = [];
  for (let s = 0; s < segs; s += 1) {
    const ns = (s + 1) % segs;
    out.addTriangle(centerIdx, rings[0][ns], rings[0][s]);
    surfaceTris.push([centerPos, ringPos[0][ns], ringPos[0][s]]);
  }
  for (let r = 0; r < rings.length - 1; r += 1) {
    for (let s = 0; s < segs; s += 1) {
      const ns = (s + 1) % segs;
      out.addQuad(rings[r][s], rings[r][ns], rings[r + 1][ns], rings[r + 1][s]);
      surfaceTris.push([ringPos[r][s], ringPos[r][ns], ringPos[r + 1][ns]]);
      surfaceTris.push([ringPos[r][s], ringPos[r + 1][ns], ringPos[r + 1][s]]);
    }
  }

  return (wx: number, wz: number): number => {
    let bestY = -Infinity;
    for (let i = 0; i < surfaceTris.length; i += 1) {
      const [a, b, c] = surfaceTris[i];
      const y = sampleTriangleHeightXZ(wx, wz, a, b, c);
      if (y !== null && y > bestY) {
        bestY = y;
      }
    }
    return bestY;
  };
}

function sampleTriangleHeightXZ(
  px: number,
  pz: number,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
): number | null {
  const v0x = c[0] - a[0];
  const v0z = c[2] - a[2];
  const v1x = b[0] - a[0];
  const v1z = b[2] - a[2];
  const v2x = px - a[0];
  const v2z = pz - a[2];

  const dot00 = v0x * v0x + v0z * v0z;
  const dot01 = v0x * v1x + v0z * v1z;
  const dot02 = v0x * v2x + v0z * v2z;
  const dot11 = v1x * v1x + v1z * v1z;
  const dot12 = v1x * v2x + v1z * v2z;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-10) return null;

  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  if (u >= -1e-4 && v >= -1e-4 && u + v <= 1 + 1e-4) {
    return a[1] + u * (c[1] - a[1]) + v * (b[1] - a[1]);
  }
  return null;
}

function appendOrganicTube(
  out: MeshBuilder,
  points: readonly THREE.Vector3[],
  radii: readonly number[],
  sides: number,
  colorFn: (t: number, angle: number, pos: THREE.Vector3, outColor: THREE.Color) => void,
): void {
  const count = points.length;
  if (count < 2) return;

  const rings: number[][] = [];
  let hasFrame = false;

  for (let j = 0; j < count; j += 1) {
    const t = j / (count - 1);
    const curr = points[j];
    const prev = points[Math.max(0, j - 1)];
    const next = points[Math.min(count - 1, j + 1)];

    SCRATCH_TANGENT.subVectors(next, prev);
    if (SCRATCH_TANGENT.lengthSq() < 1e-10) {
      SCRATCH_TANGENT.set(0, 0, 1);
    } else {
      SCRATCH_TANGENT.normalize();
    }

    if (!hasFrame) {
      const refUp = Math.abs(SCRATCH_TANGENT.y) > 0.92 ? SCRATCH_VEC_A.set(1, 0, 0) : SCRATCH_VEC_A.set(0, 1, 0);
      SCRATCH_RIGHT.crossVectors(refUp, SCRATCH_TANGENT).normalize();
      SCRATCH_UP.crossVectors(SCRATCH_TANGENT, SCRATCH_RIGHT).normalize();
      // Ensure right x up === tangent
      SCRATCH_RIGHT.crossVectors(SCRATCH_UP, SCRATCH_TANGENT).normalize();
      hasFrame = true;
    } else {
      // Parallel-transport frame along curve without twisting
      SCRATCH_RIGHT.addScaledVector(SCRATCH_TANGENT, -SCRATCH_RIGHT.dot(SCRATCH_TANGENT));
      if (SCRATCH_RIGHT.lengthSq() < 1e-6) {
        const fallback = Math.abs(SCRATCH_TANGENT.y) > 0.92 ? SCRATCH_VEC_A.set(1, 0, 0) : SCRATCH_VEC_A.set(0, 1, 0);
        SCRATCH_RIGHT.crossVectors(fallback, SCRATCH_TANGENT);
      }
      SCRATCH_RIGHT.normalize();
      SCRATCH_UP.crossVectors(SCRATCH_TANGENT, SCRATCH_RIGHT).normalize();
    }

    const r = Math.max(0.015, radii[j]);
    const row: number[] = [];
    for (let s = 0; s < sides; s += 1) {
      const ang = (s / sides) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      SCRATCH_VEC_B.copy(curr)
        .addScaledVector(SCRATCH_RIGHT, ca * r)
        .addScaledVector(SCRATCH_UP, sa * r);
      colorFn(t, ang, SCRATCH_VEC_B, SCRATCH_COLOR);
      row.push(
        out.addVertex(
          SCRATCH_VEC_B.x,
          SCRATCH_VEC_B.y,
          SCRATCH_VEC_B.z,
          SCRATCH_COLOR.r,
          SCRATCH_COLOR.g,
          SCRATCH_COLOR.b,
        ),
      );
    }
    rings.push(row);
  }

  for (let j = 0; j < count - 1; j += 1) {
    for (let s = 0; s < sides; s += 1) {
      const ns = (s + 1) % sides;
      // right x up = tangent => (a, b, d, c) gives outward radial normal
      out.addQuad(rings[j][s], rings[j][ns], rings[j + 1][ns], rings[j + 1][s]);
    }
  }

  // Start cap (-tangent)
  SCRATCH_TANGENT.subVectors(points[1], points[0]);
  if (SCRATCH_TANGENT.lengthSq() < 1e-10) SCRATCH_TANGENT.set(0, 0, 1);
  else SCRATCH_TANGENT.normalize();
  const r0 = Math.max(0.015, radii[0]);
  SCRATCH_VEC_C.copy(points[0]).addScaledVector(SCRATCH_TANGENT, -r0 * 0.28);
  colorFn(0, 0, SCRATCH_VEC_C, SCRATCH_COLOR);
  const startCap = out.addVertex(
    SCRATCH_VEC_C.x,
    SCRATCH_VEC_C.y,
    SCRATCH_VEC_C.z,
    SCRATCH_COLOR.r * 0.85,
    SCRATCH_COLOR.g * 0.85,
    SCRATCH_COLOR.b * 0.85,
  );
  for (let s = 0; s < sides; s += 1) {
    const ns = (s + 1) % sides;
    out.addTriangle(startCap, rings[0][ns], rings[0][s]);
  }

  // End cap (+tangent)
  SCRATCH_TANGENT.subVectors(points[count - 1], points[count - 2]);
  if (SCRATCH_TANGENT.lengthSq() < 1e-10) SCRATCH_TANGENT.set(0, 0, 1);
  else SCRATCH_TANGENT.normalize();
  const rEnd = Math.max(0.015, radii[count - 1]);
  SCRATCH_VEC_C.copy(points[count - 1]).addScaledVector(SCRATCH_TANGENT, rEnd * 0.28);
  colorFn(1, 0, SCRATCH_VEC_C, SCRATCH_COLOR);
  const endCap = out.addVertex(
    SCRATCH_VEC_C.x,
    SCRATCH_VEC_C.y,
    SCRATCH_VEC_C.z,
    SCRATCH_COLOR.r * 0.85,
    SCRATCH_COLOR.g * 0.85,
    SCRATCH_COLOR.b * 0.85,
  );
  for (let s = 0; s < sides; s += 1) {
    const ns = (s + 1) % sides;
    out.addTriangle(endCap, rings[count - 1][s], rings[count - 1][ns]);
  }
}

function appendCurvedRibBone(
  out: MeshBuilder,
  cx: number,
  cz: number,
  sampleGroundY: (x: number, z: number) => number,
  yaw: number,
  length: number,
  lightColor: THREE.Color,
  shadeColor: THREE.Color,
  rng: SeededRandom,
): void {
  const dirX = Math.sin(yaw);
  const dirZ = Math.cos(yaw);
  const perpX = Math.cos(yaw);
  const perpZ = -Math.sin(yaw);
  const arcBow = length * rng.range(0.24, 0.36);
  const archLift = length * rng.range(0.08, 0.15);

  const steps = 6;
  const pts: THREE.Vector3[] = [];
  const radii: number[] = [];
  const baseRad = rng.range(0.056, 0.076);

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const along = (t - 0.5) * length;
    const bow = Math.sin(t * Math.PI) * arcBow;
    const lift = Math.sin(t * Math.PI) * archLift;
    const px = cx + dirX * along + perpX * bow;
    const pz = cz + dirZ * along + perpZ * bow;
    const rad = baseRad * (1 - 0.48 * t);
    const groundY = sampleGroundY(px, pz);
    pts.push(new THREE.Vector3(px, groundY + rad * 0.72 + lift + 0.035, pz));
    radii.push(rad);
  }

  appendOrganicTube(out, pts, radii, 6, (t, ang, _pos, col) => {
    const top = Math.max(0, Math.sin(ang));
    col.copy(shadeColor).lerp(lightColor, 0.48 + top * 0.5 - t * 0.08);
  });
}

function appendLimbBone(
  out: MeshBuilder,
  cx: number,
  cz: number,
  sampleGroundY: (x: number, z: number) => number,
  yaw: number,
  length: number,
  lightColor: THREE.Color,
  shadeColor: THREE.Color,
  rng: SeededRandom,
): void {
  const dirX = Math.sin(yaw);
  const dirZ = Math.cos(yaw);
  const shaftR = rng.range(0.062, 0.086);
  const profile: ReadonlyArray<[number, number]> = [
    [0.0, shaftR * 1.48],
    [0.14, shaftR * 1.68],
    [0.26, shaftR * 0.96],
    [0.5, shaftR * 0.86],
    [0.74, shaftR * 0.98],
    [0.86, shaftR * 1.62],
    [1.0, shaftR * 1.38],
  ];

  const pts: THREE.Vector3[] = [];
  const radii: number[] = [];
  for (let i = 0; i < profile.length; i += 1) {
    const [t, r] = profile[i];
    const along = (t - 0.5) * length;
    const px = cx + dirX * along;
    const pz = cz + dirZ * along;
    const groundY = sampleGroundY(px, pz);
    pts.push(new THREE.Vector3(px, groundY + r * 0.72 + 0.04, pz));
    radii.push(r);
  }

  appendOrganicTube(out, pts, radii, 7, (_t, ang, _pos, col) => {
    const top = Math.max(0, Math.sin(ang));
    col.copy(shadeColor).lerp(lightColor, 0.46 + top * 0.52);
  });
}

function appendBoneFragment(
  out: MeshBuilder,
  cx: number,
  cy: number,
  cz: number,
  yaw: number,
  size: number,
  lightColor: THREE.Color,
  shadeColor: THREE.Color,
  rng: SeededRandom,
): void {
  const color = SCRATCH_COLOR.copy(shadeColor).lerp(lightColor, rng.range(0.55, 0.95));
  appendSmoothPebble(
    out,
    cx,
    cy + size * 0.24,
    cz,
    size * rng.range(0.9, 1.3),
    size * rng.range(0.42, 0.68),
    size * rng.range(0.65, 1.05),
    yaw,
    color,
  );
}

function appendSmoothPebble(
  out: MeshBuilder,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  yaw: number,
  color: THREE.Color,
): void {
  const segs = 7;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const rings: number[][] = [];
  const levels: ReadonlyArray<[number, number]> = [
    [-0.65, 0.72],
    [0.0, 1.0],
    [0.65, 0.72],
  ];

  for (let r = 0; r < levels.length; r += 1) {
    const [yf, rf] = levels[r];
    const row: number[] = [];
    for (let s = 0; s < segs; s += 1) {
      const ang = (s / segs) * Math.PI * 2;
      const lx = Math.cos(ang) * rx * rf;
      const lz = Math.sin(ang) * rz * rf;
      const wx = cx + lx * cosY + lz * sinY;
      const wz = cz - lx * sinY + lz * cosY;
      const wy = cy + yf * ry;
      const shade = 0.72 + (yf * 0.5 + 0.5) * 0.32;
      row.push(out.addVertex(wx, wy, wz, color.r * shade, color.g * shade, color.b * shade));
    }
    rings.push(row);
  }

  for (let r = 0; r < rings.length - 1; r += 1) {
    for (let s = 0; s < segs; s += 1) {
      const ns = (s + 1) % segs;
      out.addQuad(rings[r][s], rings[r + 1][s], rings[r + 1][ns], rings[r][ns]);
    }
  }

  const top = out.addVertex(cx, cy + ry, cz, color.r * 1.02, color.g * 1.02, color.b * 1.02);
  const bot = out.addVertex(cx, cy - ry, cz, color.r * 0.55, color.g * 0.55, color.b * 0.55);
  for (let s = 0; s < segs; s += 1) {
    const ns = (s + 1) % segs;
    out.addTriangle(top, rings[2][ns], rings[2][s]);
    out.addTriangle(bot, rings[0][s], rings[0][ns]);
  }
}

function appendLowFernTuft(
  out: MeshBuilder,
  cx: number,
  cy: number,
  cz: number,
  scale: number,
  baseColor: THREE.Color,
  tipColor: THREE.Color,
  rng: SeededRandom,
): void {
  const fronds = rng.int(5, 7);
  for (let f = 0; f < fronds; f += 1) {
    const ang = (f / fronds) * Math.PI * 2 + rng.range(-0.22, 0.22);
    const len = scale * rng.range(0.72, 1.15);
    const width = len * rng.range(0.24, 0.34);
    const archH = len * rng.range(0.28, 0.44);
    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    const px = -dz;
    const pz = dx;

    // Single-sheet arched V-ribbed frond (used with DoubleSide, zero opposite-winding vertex cancellation)
    const vBase = out.addVertex(cx, cy + 0.02, cz, baseColor.r * 0.78, baseColor.g * 0.78, baseColor.b * 0.78);
    const midX = cx + dx * len * 0.48;
    const midZ = cz + dz * len * 0.48;
    const midY = cy + archH;

    SCRATCH_COLOR.copy(baseColor).lerp(tipColor, 0.48);
    const vMidL = out.addVertex(
      midX + px * width * 0.5,
      midY - 0.035 * scale,
      midZ + pz * width * 0.5,
      SCRATCH_COLOR.r,
      SCRATCH_COLOR.g,
      SCRATCH_COLOR.b,
    );
    const vMidC = out.addVertex(
      midX,
      midY + 0.02 * scale,
      midZ,
      SCRATCH_COLOR.r * 0.92,
      SCRATCH_COLOR.g * 0.92,
      SCRATCH_COLOR.b * 0.92,
    );
    const vMidR = out.addVertex(
      midX - px * width * 0.5,
      midY - 0.035 * scale,
      midZ - pz * width * 0.5,
      SCRATCH_COLOR.r,
      SCRATCH_COLOR.g,
      SCRATCH_COLOR.b,
    );

    const vTip = out.addVertex(
      cx + dx * len,
      cy + archH * 0.52,
      cz + dz * len,
      tipColor.r,
      tipColor.g,
      tipColor.b,
    );

    out.addTriangle(vBase, vMidC, vMidL);
    out.addTriangle(vBase, vMidR, vMidC);
    out.addTriangle(vMidL, vMidC, vTip);
    out.addTriangle(vMidC, vMidR, vTip);
  }
}

// -----------------------------------------------------------------------------
// Safe Indexed / Non-Indexed Geometry Builder with Guaranteed Finite Unit Normals
// -----------------------------------------------------------------------------

class MeshBuilder {
  private readonly positions: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];

  addVertex(x: number, y: number, z: number, r: number, g: number, b: number): number {
    const idx = this.positions.length / 3;
    this.positions.push(
      Number.isFinite(x) ? x : 0,
      Number.isFinite(y) ? y : 0,
      Number.isFinite(z) ? z : 0,
    );
    this.colors.push(clamp01(r), clamp01(g), clamp01(b));
    return idx;
  }

  addTriangle(a: number, b: number, c: number): void {
    if (a === b || b === c || c === a) return;
    const ax = this.positions[a * 3];
    const ay = this.positions[a * 3 + 1];
    const az = this.positions[a * 3 + 2];
    const abx = this.positions[b * 3] - ax;
    const aby = this.positions[b * 3 + 1] - ay;
    const abz = this.positions[b * 3 + 2] - az;
    const acx = this.positions[c * 3] - ax;
    const acy = this.positions[c * 3 + 1] - ay;
    const acz = this.positions[c * 3 + 2] - az;

    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    if (nx * nx + ny * ny + nz * nz < 1e-10) {
      return;
    }
    this.indices.push(a, b, c);
  }

  addQuad(a: number, b: number, c: number, d: number): void {
    this.addTriangle(a, b, c);
    this.addTriangle(a, c, d);
  }

  build(facetedNonIndexed: boolean): THREE.BufferGeometry | null {
    if (this.indices.length === 0) return null;

    if (facetedNonIndexed) {
      // Emit crisp unshared triangles so every faceted face normal is exact unit length 1.0
      const triVerts = this.indices.length;
      const outPos = new Float32Array(triVerts * 3);
      const outCol = new Float32Array(triVerts * 3);
      for (let i = 0; i < triVerts; i += 1) {
        const src = this.indices[i] * 3;
        const dst = i * 3;
        outPos[dst] = this.positions[src];
        outPos[dst + 1] = this.positions[src + 1];
        outPos[dst + 2] = this.positions[src + 2];
        outCol[dst] = this.colors[src];
        outCol[dst + 1] = this.colors[src + 1];
        outCol[dst + 2] = this.colors[src + 2];
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
      geo.computeVertexNormals();
      sanitizeNormals(geo);
      geo.computeBoundingSphere();
      return geo;
    }

    // Compact to referenced vertices only so zero orphan vertices exist
    const vertexCount = this.positions.length / 3;
    const remap = new Int32Array(vertexCount).fill(-1);
    const compactPos: number[] = [];
    const compactCol: number[] = [];
    const compactIdx: number[] = [];
    let nextId = 0;

    for (let i = 0; i < this.indices.length; i += 1) {
      const orig = this.indices[i];
      let mapped = remap[orig];
      if (mapped === -1) {
        mapped = nextId;
        remap[orig] = mapped;
        nextId += 1;
        compactPos.push(
          this.positions[orig * 3],
          this.positions[orig * 3 + 1],
          this.positions[orig * 3 + 2],
        );
        compactCol.push(
          this.colors[orig * 3],
          this.colors[orig * 3 + 1],
          this.colors[orig * 3 + 2],
        );
      }
      compactIdx.push(mapped);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(compactPos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(compactCol, 3));
    geo.setIndex(compactIdx);
    geo.computeVertexNormals();
    sanitizeNormals(geo);
    geo.computeBoundingSphere();
    return geo;
  }
}

function sanitizeNormals(geo: THREE.BufferGeometry): void {
  const norm = geo.getAttribute('normal');
  if (!norm) return;
  for (let i = 0; i < norm.count; i += 1) {
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    const len = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(len) || len < 0.95) {
      if (Number.isFinite(len) && len > 1e-6) {
        norm.setXYZ(i, nx / len, ny / len, nz / len);
      } else {
        norm.setXYZ(i, 0, 1, 0);
      }
    }
  }
  norm.needsUpdate = true;
}

// -----------------------------------------------------------------------------
// Terrain Sampling & Placement Helper Functions
// -----------------------------------------------------------------------------

function createEraHabitatPalette(eraId: EraId, terrain: TerrainSystem): EraHabitatPalette {
  const soil = terrain.getSoilPalette();

  if (eraId === 'triassic') {
    return {
      shelterRock: new THREE.Color('#9c6248').lerp(soil.rock, 0.25),
      shelterStrata: new THREE.Color('#bb8059'),
      shelterShadow: new THREE.Color('#472c21'),
      shelterMoss: new THREE.Color('#6b6d3e'),
      shelterFloor: new THREE.Color('#86563c'),
      denBasalt: new THREE.Color('#5e483e').lerp(soil.volcano, 0.22),
      denRidge: new THREE.Color('#8a6b59'),
      denInterior: new THREE.Color('#241a17'),
      denFloor: new THREE.Color('#634737'),
      boneLight: new THREE.Color('#ccc4b0'),
      boneShade: new THREE.Color('#988e7b'),
      baskingStoneDry: new THREE.Color('#98684c'),
      baskingStoneWet: new THREE.Color('#523628'),
      woodDry: new THREE.Color('#745c46'),
      woodWet: new THREE.Color('#4a392b'),
      woodMoss: new THREE.Color('#5d6236'),
      roostRock: new THREE.Color('#64463a').lerp(soil.rock, 0.2),
      roostGuano: new THREE.Color('#b8b0a0'),
      nestingCenter: new THREE.Color('#9c6546'),
      nestingRim: new THREE.Color('#83543a'),
      nestingMoss: new THREE.Color('#6b5e3b').lerp(soil.valleyLow, 0.35),
      pebbleLight: new THREE.Color('#997157'),
      pebbleDark: new THREE.Color('#614233'),
      fernBase: new THREE.Color('#4d552c'),
      fernTip: new THREE.Color('#686e39'),
    };
  }

  if (eraId === 'cretaceous') {
    return {
      shelterRock: new THREE.Color('#7a7365').lerp(soil.rock, 0.25),
      shelterStrata: new THREE.Color('#998f79'),
      shelterShadow: new THREE.Color('#39352e'),
      shelterMoss: new THREE.Color('#516639'),
      shelterFloor: new THREE.Color('#6e5e47'),
      denBasalt: new THREE.Color('#55514c').lerp(soil.volcano, 0.22),
      denRidge: new THREE.Color('#7d766b'),
      denInterior: new THREE.Color('#201e1c'),
      denFloor: new THREE.Color('#584e40'),
      boneLight: new THREE.Color('#ccc4b0'),
      boneShade: new THREE.Color('#97907e'),
      baskingStoneDry: new THREE.Color('#7e7665'),
      baskingStoneWet: new THREE.Color('#444037'),
      woodDry: new THREE.Color('#6b5a47'),
      woodWet: new THREE.Color('#40372c'),
      woodMoss: new THREE.Color('#4c6034'),
      roostRock: new THREE.Color('#59554e').lerp(soil.rock, 0.2),
      roostGuano: new THREE.Color('#b8b2a5'),
      nestingCenter: new THREE.Color('#7d6b4f'),
      nestingRim: new THREE.Color('#63573f'),
      nestingMoss: new THREE.Color('#4f5d37').lerp(soil.valleyLow, 0.35),
      pebbleLight: new THREE.Color('#898271'),
      pebbleDark: new THREE.Color('#534f45'),
      fernBase: new THREE.Color('#3d5428'),
      fernTip: new THREE.Color('#587035'),
    };
  }

  // Jurassic: mossy slate/basalt, rich forest moss & weathered woodland timber
  return {
    shelterRock: new THREE.Color('#6c7168').lerp(soil.rock, 0.25),
    shelterStrata: new THREE.Color('#8b8f81'),
    shelterShadow: new THREE.Color('#313531'),
    shelterMoss: new THREE.Color('#476036'),
    shelterFloor: new THREE.Color('#615742'),
    denBasalt: new THREE.Color('#505453').lerp(soil.volcano, 0.22),
    denRidge: new THREE.Color('#767b76'),
    denInterior: new THREE.Color('#1e2121'),
    denFloor: new THREE.Color('#534b3d'),
    boneLight: new THREE.Color('#ccc4b0'),
    boneShade: new THREE.Color('#948e7d'),
    baskingStoneDry: new THREE.Color('#6f6f62'),
    baskingStoneWet: new THREE.Color('#3b3f39'),
    woodDry: new THREE.Color('#635442'),
    woodWet: new THREE.Color('#3c342a'),
    woodMoss: new THREE.Color('#435931'),
    roostRock: new THREE.Color('#525652').lerp(soil.rock, 0.2),
    roostGuano: new THREE.Color('#b8b2a6'),
    nestingCenter: new THREE.Color('#665a43'),
    nestingRim: new THREE.Color('#534d38'),
    nestingMoss: new THREE.Color('#435531').lerp(soil.valleyLow, 0.35),
    pebbleLight: new THREE.Color('#7e7d71'),
    pebbleDark: new THREE.Color('#4c4e46'),
    fernBase: new THREE.Color('#364f25'),
    fernTip: new THREE.Color('#4f6a31'),
  };
}

function collectWaterfallPoints(riverPath: readonly RiverPathNode[]): Array<{ x: number; z: number }> {
  const pts: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < riverPath.length; i += 2) {
    const n = riverPath[i];
    if (n.t >= 0.04 && n.t <= 0.34) {
      pts.push({ x: n.x, z: n.z });
    }
  }
  return pts;
}

function isNearPoints(
  x: number,
  z: number,
  pts: ReadonlyArray<{ x: number; z: number }>,
  minDist: number,
): boolean {
  const minDistSq = minDist * minDist;
  for (let i = 0; i < pts.length; i += 1) {
    const dx = x - pts[i].x;
    const dz = z - pts[i].z;
    if (dx * dx + dz * dz < minDistSq) return true;
  }
  return false;
}

function isInsideExclusions(
  x: number,
  z: number,
  pad: number,
  zones: ReadonlyArray<ExclusionZone>,
): boolean {
  for (let i = 0; i < zones.length; i += 1) {
    const zItem = zones[i];
    const r = zItem.radius + pad;
    const dx = x - zItem.x;
    const dz = z - zItem.z;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

function measureFootprintRelief(
  terrain: TerrainSystem,
  x: number,
  z: number,
  radius: number,
  minDryHeight: number,
): { allDry: boolean; span: number } {
  let minH = terrain.getHeightAt(x, z);
  let maxH = minH;
  let allDry = minH >= minDryHeight;

  for (let i = 0; i < 8; i += 1) {
    const ang = (i / 8) * Math.PI * 2;
    const h = terrain.getHeightAt(x + Math.cos(ang) * radius, z + Math.sin(ang) * radius);
    if (h < minDryHeight) allDry = false;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  return { allDry, span: maxH - minH };
}

function computeDownhillValleyFacing(
  normal: THREE.Vector3,
  x: number,
  z: number,
  valleyX: number,
  valleyZ: number,
): number {
  const horizLen = Math.hypot(normal.x, normal.z);
  if (horizLen > 0.045) {
    // Normal horizontal projection points directly downhill!
    return Math.atan2(normal.x, normal.z);
  }
  return Math.atan2(valleyX - x, valleyZ - z);
}

function findWaterFacingDirection(
  terrain: TerrainSystem,
  x: number,
  z: number,
  waterLevel: number,
): number | null {
  let bestDepth = 0;
  let sumX = 0;
  let sumZ = 0;
  let weightSum = 0;

  const dirs = 16;
  for (let i = 0; i < dirs; i += 1) {
    const ang = (i / dirs) * Math.PI * 2;
    const dx = Math.sin(ang);
    const dz = Math.cos(ang);
    for (const dist of [4.5, 8.5, 13.0]) {
      const h = terrain.getHeightAt(x + dx * dist, z + dz * dist);
      const depth = waterLevel - h;
      if (depth > 0.12) {
        const w = depth / dist;
        sumX += dx * w;
        sumZ += dz * w;
        weightSum += w;
        if (depth > bestDepth) bestDepth = depth;
      }
    }
  }

  if (bestDepth < 0.18 || weightSum <= 1e-6) {
    return null;
  }
  return Math.atan2(sumX, sumZ);
}

function pickSpacedCandidates(
  sortedCandidates: readonly CandidatePoint[],
  outSites: HabitatSite[],
  otherCategorySites: readonly HabitatSite[],
  targetCount: number,
  minSameSpacing: number,
  kind: HabitatSiteKind,
  radius: number,
): void {
  const minSameSq = minSameSpacing * minSameSpacing;

  for (let i = 0; i < sortedCandidates.length && outSites.length < targetCount; i += 1) {
    const c = sortedCandidates[i];
    let ok = true;

    for (let j = 0; j < outSites.length; j += 1) {
      const prev = outSites[j];
      const dx = c.x - prev.x;
      const dz = c.z - prev.z;
      if (dx * dx + dz * dz < minSameSq) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    for (let j = 0; j < otherCategorySites.length; j += 1) {
      const other = otherCategorySites[j];
      const minGap = radius + other.radius + 7.5;
      const dx = c.x - other.x;
      const dz = c.z - other.z;
      if (dx * dx + dz * dz < minGap * minGap) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    outSites.push({
      id: `${kind}-${outSites.length + 1}`,
      kind,
      x: c.x,
      y: c.y,
      z: c.z,
      facing: c.facing,
      radius,
    });
  }
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
