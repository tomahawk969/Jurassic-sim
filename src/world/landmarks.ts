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

interface OutcropPlacement {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rx: number;
  ry: number;
  rz: number;
  shade: number;
  warmth: number;
}

interface BasaltPlacement {
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  rotY: number;
  tiltX: number;
  tiltZ: number;
  shade: number;
}

interface SteamVentSite {
  x: number;
  y: number;
  z: number;
  riseHeight: number;
  baseRadius: number;
  maxRadius: number;
  intensity: number;
}

interface SteamWispRecord {
  ventIndex: number;
  phaseOffset: number;
  cycleDuration: number;
  swirlRadius: number;
  swirlPhase: number;
  driftMul: number;
}

const OUTCROP_BUDGET: Record<QualityLevel, number> = {
  low: 48,
  medium: 90,
  high: 140,
};

const BASALT_BUDGET: Record<QualityLevel, number> = {
  low: 56,
  medium: 118,
  high: 186,
};

const STEAM_BUDGET: Record<QualityLevel, number> = {
  low: 20,
  medium: 36,
  high: 56,
};

const MAX_STEAM_WISPS = 56;

/**
 * Geological landmarks and volcanic geothermal features:
 * - Stratified hero rock outcrops on steep slopes, valley ridges, and riverbanks
 * - Hexagonal columnar basalt clusters flanking the volcano cone
 * - Smoldering caldera magma fissure glow (blooms subtly at dusk/night)
 * - Mineral-rimmed turquoise hot spring pool near the volcano base
 * - Wind-drifted geothermal fumarole and hot-spring steam wisps
 */
export class WorldLandmarks {
  readonly group = new THREE.Group();

  private readonly outcropGeometry: THREE.BufferGeometry;
  private readonly outcropMaterial: THREE.MeshStandardMaterial;
  private readonly outcropMesh: THREE.InstancedMesh;
  private readonly outcropRecords: OutcropPlacement[] = [];

  private readonly basaltGeometry: THREE.BufferGeometry;
  private readonly basaltMaterial: THREE.MeshStandardMaterial;
  private readonly basaltMesh: THREE.InstancedMesh;
  private readonly basaltRecords: BasaltPlacement[] = [];

  private readonly calderaGeometry: THREE.CircleGeometry;
  private readonly calderaMaterial: THREE.ShaderMaterial;
  private readonly calderaMesh: THREE.Mesh;

  private readonly hotSpringAnchor: THREE.Vector3 | null;
  private readonly hotSpringRimGeometry: THREE.BufferGeometry | null = null;
  private readonly hotSpringRimMaterial: THREE.MeshStandardMaterial | null = null;
  private readonly hotSpringBasinGeometry: THREE.BufferGeometry | null = null;
  private readonly hotSpringBasinMaterial: THREE.MeshStandardMaterial | null = null;
  private readonly hotSpringBoulderMesh: THREE.InstancedMesh | null = null;
  private readonly hotSpringBoulderMaterial: THREE.MeshStandardMaterial | null = null;
  private readonly hotSpringPoolGeometry: THREE.CircleGeometry | null = null;
  private readonly hotSpringPoolMaterial: THREE.ShaderMaterial | null = null;

  private readonly steamGeometry: THREE.IcosahedronGeometry;
  private readonly steamMaterial: THREE.ShaderMaterial;
  private readonly steamMesh: THREE.InstancedMesh;
  private readonly steamAlphaArray: Float32Array;
  private readonly steamAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly steamVents: SteamVentSite[] = [];
  private readonly steamWisps: SteamWispRecord[] = [];
  private activeSteamCount = MAX_STEAM_WISPS;

  private readonly tempPos = new THREE.Vector3();
  private readonly tempEuler = new THREE.Euler();
  private readonly tempQuat = new THREE.Quaternion();
  private readonly tempScale = new THREE.Vector3();
  private readonly tempMat = new THREE.Matrix4();
  private readonly tempColor = new THREE.Color();

  constructor(
    terrain: TerrainSystem,
    era: EraConfig,
    seed: string,
    quality: QualityPresetConfig,
  ) {
    this.group.name = 'WorldLandmarks';

    const rng = new SeededRandom(`${seed}::landmarks::${era.id}`);
    const palette = terrain.getSoilPalette();
    const volcano = terrain.getVolcanoInfo();
    const spawn = terrain.getRecommendedSpawnPoint();
    const lake = terrain.getLakeInfo();

    // 1. Stratified Hero Rock Outcrops
    this.outcropGeometry = createHeroOutcropGeometry();
    this.outcropMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.02,
      flatShading: true,
    });
    this.generateOutcropPlacements(rng.fork('outcrops'), terrain, spawn, lake, volcano);
    this.outcropMesh = new THREE.InstancedMesh(
      this.outcropGeometry,
      this.outcropMaterial,
      Math.max(1, this.outcropRecords.length),
    );
    this.outcropMesh.name = 'HeroOutcrops';
    this.outcropMesh.receiveShadow = true;
    this.populateOutcrops(palette.rock, palette.hill);
    this.group.add(this.outcropMesh);

    // 2. Hexagonal Columnar Basalt around volcano flanks
    this.basaltGeometry = createBasaltColumnGeometry();
    this.basaltMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.06,
      flatShading: true,
    });
    this.generateBasaltPlacements(rng.fork('basalt'), terrain, volcano);
    this.basaltMesh = new THREE.InstancedMesh(
      this.basaltGeometry,
      this.basaltMaterial,
      Math.max(1, this.basaltRecords.length),
    );
    this.basaltMesh.name = 'ColumnarBasalt';
    this.basaltMesh.receiveShadow = true;
    this.populateBasalt(palette.volcano, palette.rock);
    this.group.add(this.basaltMesh);

    // 3. Caldera Magma Fissure Glow inside volcano crater bottom
    const calderaRadius = Math.max(4.5, volcano.rimRadius * 0.62);
    this.calderaGeometry = new THREE.CircleGeometry(calderaRadius, 28);
    this.calderaGeometry.rotateX(-Math.PI / 2);
    this.calderaMaterial = createCalderaGlowMaterial(era);
    this.calderaMesh = new THREE.Mesh(this.calderaGeometry, this.calderaMaterial);
    this.calderaMesh.name = 'CalderaEmberGlow';
    this.calderaMesh.position.set(volcano.x, volcano.calderaFloorY + 0.6, volcano.z);
    this.calderaMesh.castShadow = false;
    this.calderaMesh.receiveShadow = false;
    this.group.add(this.calderaMesh);

    // 4. Geothermal Mineral Hot Spring Pool near volcano base
    this.hotSpringAnchor = this.findHotSpringSite(
      rng.fork('hotspring'),
      terrain,
      volcano,
      spawn,
    );
    if (this.hotSpringAnchor) {
      const springRadius = 5.6;
      const rimRng = rng.fork('rim');
      const rimGeo = createHotSpringRimGeometry(springRadius, rimRng);
      const rimMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.88,
        metalness: 0.04,
        flatShading: true,
      });
      const rimMesh = new THREE.Mesh(rimGeo, rimMat);
      rimMesh.name = 'HotSpringRim';
      rimMesh.position.copy(this.hotSpringAnchor);
      rimMesh.receiveShadow = true;
      rimMesh.castShadow = true;
      this.group.add(rimMesh);
      this.hotSpringRimGeometry = rimGeo;
      this.hotSpringRimMaterial = rimMat;

      // Dark volcanic rock basin floor seated beneath the translucent pool so terrain never bleeds through
      const basinGeo = createHotSpringBasinGeometry(springRadius * 0.85, rng.fork('basin'));
      const basinMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.95,
        metalness: 0.02,
        flatShading: true,
      });
      const basinMesh = new THREE.Mesh(basinGeo, basinMat);
      basinMesh.name = 'HotSpringBasin';
      basinMesh.position.copy(this.hotSpringAnchor);
      basinMesh.receiveShadow = true;
      basinMesh.castShadow = false;
      this.group.add(basinMesh);
      this.hotSpringBasinGeometry = basinGeo;
      this.hotSpringBasinMaterial = basinMat;

      // Nestled angular volcanic basalt/travertine rim boulders breaking up the terrace silhouette
      const boulderRng = rng.fork('rim-boulders');
      const boulderCount = 20;
      const boulderMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.92,
        metalness: 0.04,
        flatShading: true,
      });
      const boulderMesh = new THREE.InstancedMesh(this.outcropGeometry, boulderMat, boulderCount);
      boulderMesh.name = 'HotSpringBoulders';
      boulderMesh.receiveShadow = true;
      boulderMesh.castShadow = true;
      const darkBasaltTint = new THREE.Color('#34322e');
      const ochreRockTint = new THREE.Color('#7a5832');
      const mossRockTint = new THREE.Color('#425133');
      for (let b = 0; b < boulderCount; b += 1) {
        const ang = (b / boulderCount) * Math.PI * 2 + boulderRng.range(-0.14, 0.14);
        const radMul = boulderRng.range(0.92, 1.18);
        const dist = springRadius * radMul;
        const bx = this.hotSpringAnchor.x + Math.cos(ang) * dist;
        const bz = this.hotSpringAnchor.z + Math.sin(ang) * dist;
        const sx = boulderRng.range(0.55, 1.25);
        const sy = boulderRng.range(0.32, 0.72);
        const sz = boulderRng.range(0.52, 1.18);
        const rimBaseY =
          this.hotSpringAnchor.y + THREE.MathUtils.lerp(0.5, -0.05, (radMul - 0.92) / 0.26);
        const by = rimBaseY - sy * 0.28;
        this.tempPos.set(bx, by, bz);
        this.tempEuler.set(
          boulderRng.range(-0.22, 0.22),
          boulderRng.range(0, Math.PI * 2),
          boulderRng.range(-0.22, 0.22),
        );
        this.tempQuat.setFromEuler(this.tempEuler);
        this.tempScale.set(sx, sy, sz);
        this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
        boulderMesh.setMatrixAt(b, this.tempMat);

        const roll = boulderRng.next();
        this.tempColor.copy(darkBasaltTint);
        if (roll < 0.35) {
          this.tempColor.lerp(ochreRockTint, boulderRng.range(0.25, 0.58));
        } else if (roll < 0.65) {
          this.tempColor.lerp(mossRockTint, boulderRng.range(0.22, 0.52));
        }
        this.tempColor.multiplyScalar(boulderRng.range(0.76, 1.12));
        boulderMesh.setColorAt(b, this.tempColor);
      }
      boulderMesh.instanceMatrix.needsUpdate = true;
      if (boulderMesh.instanceColor) {
        boulderMesh.instanceColor.needsUpdate = true;
      }
      this.group.add(boulderMesh);
      this.hotSpringBoulderMesh = boulderMesh;
      this.hotSpringBoulderMaterial = boulderMat;

      const poolGeo = new THREE.CircleGeometry(springRadius * 0.84, 48);
      poolGeo.rotateX(-Math.PI / 2);
      const poolMat = createHotSpringPoolMaterial(era);
      const poolMesh = new THREE.Mesh(poolGeo, poolMat);
      poolMesh.name = 'HotSpringPool';
      poolMesh.position.set(
        this.hotSpringAnchor.x,
        this.hotSpringAnchor.y + 0.34,
        this.hotSpringAnchor.z,
      );
      this.group.add(poolMesh);
      this.hotSpringPoolGeometry = poolGeo;
      this.hotSpringPoolMaterial = poolMat;

      this.steamVents.push({
        x: this.hotSpringAnchor.x,
        y: this.hotSpringAnchor.y + 0.45,
        z: this.hotSpringAnchor.z,
        riseHeight: 9.5,
        baseRadius: 1.5,
        maxRadius: 4.4,
        intensity: 0.9,
      });
    }

    // 5. Volcano Flank Fumarole Steam Vents
    this.populateFumaroleVents(rng.fork('fumaroles'), terrain, volcano);

    this.steamGeometry = new THREE.IcosahedronGeometry(1, 1);
    this.steamAlphaArray = new Float32Array(MAX_STEAM_WISPS);
    this.steamAlphaAttr = new THREE.InstancedBufferAttribute(this.steamAlphaArray, 1);
    this.steamAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.steamGeometry.setAttribute('aAlpha', this.steamAlphaAttr);
    this.steamMaterial = createGeothermalSteamMaterial(era);
    this.steamMesh = new THREE.InstancedMesh(
      this.steamGeometry,
      this.steamMaterial,
      MAX_STEAM_WISPS,
    );
    this.steamMesh.name = 'GeothermalSteam';
    this.steamMesh.frustumCulled = false;
    this.steamMesh.castShadow = false;
    this.steamMesh.receiveShadow = false;
    this.steamMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.buildSteamWisps(rng.fork('steam-wisps'));
    this.group.add(this.steamMesh);

    this.applyQuality(quality);
  }

  getHotSpringPosition(): THREE.Vector3 | null {
    return this.hotSpringAnchor ? this.hotSpringAnchor.clone() : null;
  }

  getExclusionZones(): ReadonlyArray<{ x: number; z: number; radius: number }> {
    return this.hotSpringAnchor
      ? [{ x: this.hotSpringAnchor.x, z: this.hotSpringAnchor.z, radius: 8.5 }]
      : [];
  }

  getOutcropCount(): number {
    return this.outcropMesh.count;
  }

  getBasaltCount(): number {
    return this.basaltMesh.count;
  }

  applyQuality(quality: QualityPresetConfig): void {
    const level = quality.level;
    this.outcropMesh.count = Math.min(this.outcropRecords.length, OUTCROP_BUDGET[level]);
    this.outcropMesh.castShadow = level !== 'low';
    this.outcropMesh.visible = this.outcropMesh.count > 0;

    this.basaltMesh.count = Math.min(this.basaltRecords.length, BASALT_BUDGET[level]);
    this.basaltMesh.castShadow = level === 'high';
    this.basaltMesh.visible = this.basaltMesh.count > 0;

    this.activeSteamCount =
      this.steamVents.length > 0 ? Math.min(MAX_STEAM_WISPS, STEAM_BUDGET[level]) : 0;
    this.steamMesh.count = this.activeSteamCount;
    this.steamMesh.visible = this.activeSteamCount > 0;
  }

  update(
    simTimeSeconds: number,
    weather: WeatherState,
    atmosphere: SkyAtmosphereOutput,
    sunDirection: THREE.Vector3,
    volcanoIntensity = 0,
  ): void {
    const nightWeight = smoothstep(0.14, -0.1, atmosphere.sunElevation);

    // Update caldera magma fissure glow
    const cu = this.calderaMaterial.uniforms;
    cu.uTime.value = simTimeSeconds;
    cu.uGlowStrength.value = 0.42 + nightWeight * 0.95 + volcanoIntensity * 1.45;
    (cu.uFogColor.value as THREE.Color).copy(atmosphere.fogColor);
    cu.uFogDensity.value = atmosphere.fogDensity;

    // Update hot spring pool shader
    if (this.hotSpringPoolMaterial) {
      const pu = this.hotSpringPoolMaterial.uniforms;
      pu.uTime.value = simTimeSeconds;
      (pu.uSkyColor.value as THREE.Color).copy(atmosphere.skyHorizonColor);
      (pu.uSunColor.value as THREE.Color).copy(atmosphere.sunColor);
      (pu.uSunDir.value as THREE.Vector3).copy(sunDirection);
      pu.uSunIntensity.value = atmosphere.sunIntensity;
      pu.uNightWeight.value = nightWeight;
      (pu.uFogColor.value as THREE.Color).copy(atmosphere.fogColor);
      pu.uFogDensity.value = atmosphere.fogDensity;
    }

    // Update geothermal steam wisps
    if (this.activeSteamCount > 0 && this.steamVents.length > 0) {
      const windSpeed = 0.65 + weather.windStrength * 1.45;
      const windX = weather.windDirectionX * windSpeed;
      const windZ = weather.windDirectionZ * windSpeed;

      for (let i = 0; i < this.activeSteamCount; i += 1) {
        const wisp = this.steamWisps[i];
        const vent = this.steamVents[wisp.ventIndex];
        const rawT = (simTimeSeconds / wisp.cycleDuration + wisp.phaseOffset) % 1;
        const t = rawT < 0 ? rawT + 1 : rawT;

        const rise = Math.pow(t, 0.85) * vent.riseHeight;
        const drift = t * t * 5.2 * wisp.driftMul;
        const swirl = t * Math.PI * 2 * 1.4 + wisp.swirlPhase;

        const x = vent.x + windX * drift + Math.cos(swirl) * wisp.swirlRadius * t;
        const y = vent.y + rise;
        const z = vent.z + windZ * drift + Math.sin(swirl) * wisp.swirlRadius * t;

        const rad = THREE.MathUtils.lerp(vent.baseRadius, vent.maxRadius, Math.pow(t, 0.62));
        this.tempPos.set(x, y, z);
        this.tempEuler.set(t * 0.5, swirl * 0.4, t * 0.25);
        this.tempQuat.setFromEuler(this.tempEuler);
        this.tempScale.set(rad, rad * THREE.MathUtils.lerp(0.75, 0.56, t), rad * 0.94);
        this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
        this.steamMesh.setMatrixAt(i, this.tempMat);

        const fadeIn = smoothstep(0.0, 0.18, t);
        const fadeOut = 1.0 - smoothstep(0.42, 1.0, t);
        // Steam looks denser in cooler dawn/dusk/night air
        const coolBoost = 0.85 + (1 - atmosphere.sunlightLevel) * 0.35;
        this.steamAlphaArray[i] = 0.24 * vent.intensity * fadeIn * fadeOut * coolBoost;
      }

      this.steamMesh.instanceMatrix.needsUpdate = true;
      this.steamAlphaAttr.needsUpdate = true;

      const su = this.steamMaterial.uniforms;
      su.uTime.value = simTimeSeconds;
      (su.uSunColor.value as THREE.Color)
        .copy(atmosphere.sunColor)
        .multiplyScalar(0.32 + atmosphere.sunIntensity * 0.36);
      (su.uSkyColor.value as THREE.Color)
        .copy(atmosphere.skyHorizonColor)
        .lerp(atmosphere.fogColor, 0.35);
      (su.uFogColor.value as THREE.Color).copy(atmosphere.fogColor);
      su.uFogDensity.value = atmosphere.fogDensity;
    }
  }

  dispose(): void {
    this.outcropGeometry.dispose();
    this.outcropMaterial.dispose();
    this.outcropMesh.dispose();
    this.basaltGeometry.dispose();
    this.basaltMaterial.dispose();
    this.basaltMesh.dispose();
    this.calderaGeometry.dispose();
    this.calderaMaterial.dispose();
    this.hotSpringRimGeometry?.dispose();
    this.hotSpringRimMaterial?.dispose();
    this.hotSpringBasinGeometry?.dispose();
    this.hotSpringBasinMaterial?.dispose();
    this.hotSpringBoulderMesh?.dispose();
    this.hotSpringBoulderMaterial?.dispose();
    this.hotSpringPoolGeometry?.dispose();
    this.hotSpringPoolMaterial?.dispose();
    this.steamGeometry.dispose();
    this.steamMaterial.dispose();
    this.steamMesh.dispose();
  }

  private generateOutcropPlacements(
    rng: SeededRandom,
    terrain: TerrainSystem,
    spawn: THREE.Vector3,
    lake: { center: THREE.Vector2; radius: number },
    volcano: ReturnType<TerrainSystem['getVolcanoInfo']>,
  ): void {
    const maxCount = OUTCROP_BUDGET.high;
    const limit = WORLD_HALF_SIZE - 14;
    const waterLevel = terrain.waterLevel;
    const attempts = maxCount * 14;

    for (let k = 0; k < attempts && this.outcropRecords.length < maxCount; k += 1) {
      const x = rng.range(-limit, limit);
      const z = rng.range(-limit, limit);

      // Keep clear of initial player spawn overlook, river channel, and caldera interior
      if (Math.hypot(x - spawn.x, z - spawn.z) < 13) continue;
      if (terrain.isInRiverChannel(x, z, 2.5)) continue;
      const volDist = Math.hypot(x - volcano.x, z - volcano.z);
      if (volDist < volcano.rimRadius * 1.85) continue;

      const sample = terrain.sampleAt(x, z);
      // Reject excessively steep cliff faces so boulders never overhang or float off edges
      if (sample.slope > 0.52) continue;
      const isSteepHill = sample.slope > 0.23 && sample.height > waterLevel + 2.5;
      const isShorePromontory =
        sample.waterDepth === 0 &&
        sample.height >= waterLevel + 0.15 &&
        sample.height <= waterLevel + 3.2 &&
        Math.hypot(x - lake.center.x, z - lake.center.y) < lake.radius * 1.55 &&
        rng.chance(0.28);

      if (!isSteepHill && !isShorePromontory) continue;

      // Avoid stacking hero boulders right on top of each other
      let tooClose = false;
      for (let j = 0; j < this.outcropRecords.length; j += 1) {
        const prev = this.outcropRecords[j];
        const minGap = isShorePromontory ? 6.5 : 8.5;
        if ((prev.x - x) ** 2 + (prev.z - z) ** 2 < minGap * minGap) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const baseScale = isSteepHill ? rng.range(2.2, 5.0) : rng.range(1.3, 2.8);
      const sx = baseScale * rng.range(0.85, 1.35);
      const sy = baseScale * rng.range(0.55, 0.92);
      const sz = baseScale * rng.range(0.82, 1.28);

      // Probe downhill perimeter corners and embed deeply based on both height & local slope
      const minCornerH = Math.min(
        terrain.getHeightAt(x + sx * 0.45, z),
        terrain.getHeightAt(x - sx * 0.45, z),
        terrain.getHeightAt(x, z + sz * 0.45),
        terrain.getHeightAt(x, z - sz * 0.45),
      );
      const slopeEmbedY = sample.height - sy * (0.48 + sample.slope * 0.45);
      const groundedY = Math.min(slopeEmbedY, minCornerH - sy * 0.12);

      this.outcropRecords.push({
        x,
        y: groundedY,
        z,
        sx,
        sy,
        sz,
        rx: rng.range(-0.14, 0.14),
        ry: rng.range(0, Math.PI * 2),
        rz: rng.range(-0.14, 0.14),
        shade: rng.range(0.76, 1.24),
        warmth: rng.range(0, 1),
      });
    }
  }

  private populateOutcrops(rockColor: THREE.Color, hillColor: THREE.Color): void {
    for (let i = 0; i < this.outcropRecords.length; i += 1) {
      const rec = this.outcropRecords[i];
      this.tempPos.set(rec.x, rec.y, rec.z);
      this.tempEuler.set(rec.rx, rec.ry, rec.rz);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(rec.sx, rec.sy, rec.sz);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.outcropMesh.setMatrixAt(i, this.tempMat);

      this.tempColor
        .copy(rockColor)
        .lerp(hillColor, rec.warmth * 0.38)
        .multiplyScalar(rec.shade);
      this.outcropMesh.setColorAt(i, this.tempColor);
    }
    this.outcropMesh.instanceMatrix.needsUpdate = true;
    if (this.outcropMesh.instanceColor) {
      this.outcropMesh.instanceColor.needsUpdate = true;
    }
  }

  private generateBasaltPlacements(
    rng: SeededRandom,
    terrain: TerrainSystem,
    volcano: ReturnType<TerrainSystem['getVolcanoInfo']>,
  ): void {
    const maxCount = BASALT_BUDGET.high;
    const clusterCount = 34;
    const limit = WORLD_HALF_SIZE - 12;
    const minRimClearance = volcano.rimRadius * 1.85;
    const maxBasaltElevation = volcano.summitY - 18;

    for (let c = 0; c < clusterCount && this.basaltRecords.length < maxCount; c += 1) {
      // Ground columnar basalt clusters strictly on mid-to-lower volcanic flanks (never spiky on crater rim)
      const angle =
        c < 6
          ? volcano.notchAngle + rng.range(-0.85, 0.85)
          : rng.range(0, Math.PI * 2);
      const minDist = Math.max(minRimClearance + 4, volcano.baseRadius * 0.44);
      const dist = rng.range(minDist, volcano.baseRadius * 0.90);
      const cx = volcano.x + Math.cos(angle) * dist;
      const cz = volcano.z + Math.sin(angle) * dist;

      if (Math.abs(cx) > limit || Math.abs(cz) > limit) continue;
      if (terrain.isInRiverChannel(cx, cz, 3.0)) continue;
      const centerSample = terrain.sampleAt(cx, cz);
      if (
        centerSample.waterDepth > 0 ||
        centerSample.height < terrain.waterLevel + 4 ||
        centerSample.height > maxBasaltElevation ||
        centerSample.slope > 0.56
      ) {
        continue;
      }

      const pillars = rng.int(6, 10);
      // Broader, stepped natural basalt ledges instead of thin spiky needles
      const clusterMaxH = rng.range(2.2, 4.4);
      const clusterRadius = rng.range(0.95, 1.55);

      for (let p = 0; p < pillars && this.basaltRecords.length < maxCount; p += 1) {
        const ringAngle = (p / pillars) * Math.PI * 2 + rng.range(-0.25, 0.25);
        const offsetR = p === 0 ? 0 : clusterRadius * rng.range(0.95, 2.05);
        const px = cx + Math.cos(ringAngle) * offsetR;
        const pz = cz + Math.sin(ringAngle) * offsetR;
        if (Math.abs(px) > limit || Math.abs(pz) > limit) continue;
        if (Math.hypot(px - volcano.x, pz - volcano.z) < minRimClearance) continue;

        const pillarSample = terrain.sampleAt(px, pz);
        if (pillarSample.height > maxBasaltElevation || pillarSample.waterDepth > 0) {
          continue;
        }
        const hFactor = p === 0 ? 1.0 : rng.range(0.45, 0.86);
        const height = clusterMaxH * hFactor;
        const radius = clusterRadius * rng.range(0.80, 1.12);

        this.basaltRecords.push({
          x: px,
          y: pillarSample.height - height * 0.35 - radius * pillarSample.slope * 0.55,
          z: pz,
          radius,
          height,
          rotY: rng.range(0, Math.PI / 3),
          tiltX: rng.range(-0.04, 0.04),
          tiltZ: rng.range(-0.04, 0.04),
          shade: rng.range(0.75, 1.22),
        });
      }
    }
  }

  private populateBasalt(volcanoColor: THREE.Color, rockColor: THREE.Color): void {
    for (let i = 0; i < this.basaltRecords.length; i += 1) {
      const rec = this.basaltRecords[i];
      this.tempPos.set(rec.x, rec.y, rec.z);
      this.tempEuler.set(rec.tiltX, rec.rotY, rec.tiltZ);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(rec.radius, rec.height, rec.radius);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.basaltMesh.setMatrixAt(i, this.tempMat);

      this.tempColor
        .copy(volcanoColor)
        .lerp(rockColor, 0.22)
        .multiplyScalar(rec.shade);
      this.basaltMesh.setColorAt(i, this.tempColor);
    }
    this.basaltMesh.instanceMatrix.needsUpdate = true;
    if (this.basaltMesh.instanceColor) {
      this.basaltMesh.instanceColor.needsUpdate = true;
    }
  }

  private findHotSpringSite(
    rng: SeededRandom,
    terrain: TerrainSystem,
    volcano: ReturnType<TerrainSystem['getVolcanoInfo']>,
    spawn: THREE.Vector3,
  ): THREE.Vector3 | null {
    const limit = WORLD_HALF_SIZE - 24;
    let bestScore = -Infinity;
    let bestPos: THREE.Vector3 | null = null;

    // Prefer the side of the volcano facing toward the central valley so visitors can discover it
    const toValleyAngle = Math.atan2(-volcano.z, -volcano.x);

    for (let i = 0; i < 96; i += 1) {
      const angle = toValleyAngle + rng.range(-1.45, 1.45);
      const dist = volcano.baseRadius * rng.range(0.76, 1.18);
      const x = volcano.x + Math.cos(angle) * dist;
      const z = volcano.z + Math.sin(angle) * dist;

      if (Math.abs(x) > limit || Math.abs(z) > limit) continue;
      if (Math.hypot(x - spawn.x, z - spawn.z) < 22) continue;

      const s = terrain.sampleAt(x, z);
      if (s.waterDepth > 0 || s.height < terrain.waterLevel + 3.2 || s.slope > 0.24) {
        continue;
      }

      // Sample full pool interior (r=2.5m, r=4.8m) and outer skirt (r=7.8m) so uphill terrain
      // never slices across the pool and the downhill skirt stays buried underground.
      let maxInnerH = s.height;
      let minOuterH = s.height;
      for (let a = 0; a < 8; a += 1) {
        const ang = (a / 8) * Math.PI * 2;
        const hInner = terrain.getHeightAt(x + Math.cos(ang) * 2.5, z + Math.sin(ang) * 2.5);
        if (hInner > maxInnerH) maxInnerH = hInner;
      }
      for (let a = 0; a < 12; a += 1) {
        const ang = (a / 12) * Math.PI * 2;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const hPoolEdge = terrain.getHeightAt(x + cosA * 4.9, z + sinA * 4.9);
        if (hPoolEdge > maxInnerH) maxInnerH = hPoolEdge;
        const hOuter = terrain.getHeightAt(x + cosA * 7.8, z + sinA * 7.8);
        if (hOuter < minOuterH) minOuterH = hOuter;
      }

      const totalDrop = maxInnerH - minOuterH;
      if (totalDrop > 2.35) continue;

      const innerRelief = maxInnerH - s.height;
      const score =
        (1 - s.slope / 0.24) * 2.4 + (1 - totalDrop / 2.35) * 2.6 - innerRelief * 1.2;
      if (score > bestScore) {
        bestScore = score;
        // Anchor above the highest terrain point in the pool footprint so terrain never cuts the water
        bestPos = new THREE.Vector3(x, maxInnerH + 0.1, z);
      }
    }

    return bestPos;
  }

  private populateFumaroleVents(
    rng: SeededRandom,
    terrain: TerrainSystem,
    volcano: ReturnType<TerrainSystem['getVolcanoInfo']>,
  ): void {
    const limit = WORLD_HALF_SIZE - 16;
    const targetVents = 5;
    let added = 0;

    for (let k = 0; k < 36 && added < targetVents; k += 1) {
      const angle = rng.range(0, Math.PI * 2);
      const dist = volcano.baseRadius * rng.range(0.28, 0.72);
      const x = volcano.x + Math.cos(angle) * dist;
      const z = volcano.z + Math.sin(angle) * dist;
      if (Math.abs(x) > limit || Math.abs(z) > limit) continue;

      const s = terrain.sampleAt(x, z);
      if (s.waterDepth > 0 || s.height < terrain.waterLevel + 10) continue;

      this.steamVents.push({
        x,
        y: s.height + 0.15,
        z,
        riseHeight: rng.range(7.5, 13.5),
        baseRadius: rng.range(0.75, 1.25),
        maxRadius: rng.range(2.4, 3.8),
        intensity: rng.range(0.65, 1.0),
      });
      added += 1;
    }
  }

  private buildSteamWisps(rng: SeededRandom): void {
    if (this.steamVents.length === 0) return;
    for (let i = 0; i < MAX_STEAM_WISPS; i += 1) {
      this.steamWisps.push({
        ventIndex: i % this.steamVents.length,
        phaseOffset: rng.next(),
        cycleDuration: rng.range(5.5, 9.2),
        swirlRadius: rng.range(0.45, 1.35),
        swirlPhase: rng.range(0, Math.PI * 2),
        driftMul: rng.range(0.85, 1.35),
      });
    }
  }
}

function createHeroOutcropGeometry(): THREE.BufferGeometry {
  const geo = new THREE.DodecahedronGeometry(1, 1);
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i += 1) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    // Deterministic angular geological stratification & craggy cleavage planes
    const strata = Math.sin(y * 7.5 + x * 2.1) * 0.11;
    const facet = Math.cos(x * 3.7 - z * 4.3) * 0.14;
    const shelf = y > 0.38 ? 0.82 : 1.0;

    x = x * (1.0 + facet + strata);
    y = y * shelf + (y < -0.2 ? -0.15 : 0.0) + strata * 0.45;
    z = z * (1.0 - facet * 0.75 + strata * 0.8);

    pos.setXYZ(i, x, y, z);

    // Baked vertical ambient occlusion & sunlit ridge top
    const light = clamp01(0.56 + y * 0.34 + strata * 0.6);
    colors[i * 3] = light;
    colors[i * 3 + 1] = light * 0.99;
    colors[i * 3 + 2] = light * 0.96;
  }

  geo.computeVertexNormals();
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function createBasaltColumnGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.54, 0.62, 1.0, 6, 2, false);
  geo.translate(0, 0.5, 0);
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);

    // Subtle weathered slant on top hexagon cap
    const topBevel = y > 0.95 ? (x * 0.08 - z * 0.06) : 0;
    pos.setXYZ(i, x, y + topBevel, z);

    const shade = clamp01(0.48 + y * 0.48);
    colors[i * 3] = shade;
    colors[i * 3 + 1] = shade * 0.98;
    colors[i * 3 + 2] = shade * 1.01;
  }

  geo.computeVertexNormals();
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function createHotSpringBasinGeometry(
  basinRadius: number,
  rng: SeededRandom,
): THREE.BufferGeometry {
  const geo = new THREE.CircleGeometry(basinRadius, 48);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);

  const deepBasalt = new THREE.Color('#161e20');
  const darkSilt = new THREE.Color('#253130');
  const mineralEdge = new THREE.Color('#5a4428');
  const scratch = new THREE.Color();

  const p3 = rng.range(0, Math.PI * 2);
  const p7 = rng.range(0, Math.PI * 2);

  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const dist = Math.hypot(x, z);
    const r = clamp01(dist / basinRadius);
    const ang = Math.atan2(z, x);
    const rockBump =
      (Math.sin(ang * 3 + p3) * 0.025 + Math.cos(ang * 7 + p7) * 0.018) * r;
    // Concave basin bowl seated strictly above anchor.y (+0.04m center -> +0.20m rim)
    const y = 0.04 + r * r * 0.16 + rockBump;
    pos.setY(i, y);

    scratch
      .copy(deepBasalt)
      .lerp(darkSilt, smoothstep(0.15, 0.72, r))
      .lerp(mineralEdge, smoothstep(0.68, 1.0, r) * 0.72);
    const shade = 0.88 + 0.18 * (0.5 + 0.5 * Math.sin(ang * 5 + p3 + r * 4.0));
    colors[i * 3] = clamp01(scratch.r * shade);
    colors[i * 3 + 1] = clamp01(scratch.g * shade);
    colors[i * 3 + 2] = clamp01(scratch.b * shade);
  }

  geo.computeVertexNormals();
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function createHotSpringRimGeometry(
  outerRadius: number,
  rng: SeededRandom,
): THREE.BufferGeometry {
  const segments = 64;
  const rings = 6;
  const ringRadii = [
    outerRadius * 0.62,
    outerRadius * 0.74,
    outerRadius * 0.86,
    outerRadius * 1.0,
    outerRadius * 1.18,
    outerRadius * 1.42,
  ];
  const ringHeights = [-0.45, 0.12, 0.62, 0.36, -0.34, -2.85];
  const ringHeightAmp = [0.06, 0.09, 0.24, 0.22, 0.2, 0.08];

  const positions = new Float32Array(rings * segments * 3);
  const colors = new Float32Array(rings * segments * 3);

  const colorWetBasalt = new THREE.Color('#222725'); // wet dark volcanic basalt inner lip
  const colorOchreCrust = new THREE.Color('#8f6538'); // warm ochre/rust mineral crust
  const colorTravertine = new THREE.Color('#6c6556'); // weathered travertine
  const colorMossCrevice = new THREE.Color('#3c4f2e'); // mossy crevices
  const colorOuterBasalt = new THREE.Color('#2e2b27'); // dark outer basalt
  const scratch = new THREE.Color();

  const p2 = rng.range(0, Math.PI * 2);
  const p3 = rng.range(0, Math.PI * 2);
  const p5 = rng.range(0, Math.PI * 2);
  const p7 = rng.range(0, Math.PI * 2);
  const p11 = rng.range(0, Math.PI * 2);
  const p13 = rng.range(0, Math.PI * 2);

  let ptr = 0;
  for (let r = 0; r < rings; r += 1) {
    const ringPhase = r * 1.53;
    const heightAmp = ringHeightAmp[r];

    for (let s = 0; s < segments; s += 1) {
      const ang = (s / segments) * Math.PI * 2;

      // Multi-frequency organic outline across non-repeating harmonics (2, 3, 5, 7, 11, 13)
      const baseWobble =
        1.0 +
        Math.sin(ang * 2 + p2) * 0.044 +
        Math.cos(ang * 3 + p3) * 0.032 +
        Math.sin(ang * 5 + p5) * 0.018 +
        Math.cos(ang * 7 + p7) * 0.01;

      // Per-ring craggy rock ledge displacement bounded below half the min ring gap
      const cragRad =
        (Math.sin(ang * 7 + p7 + ringPhase) * 0.01 +
          Math.cos(ang * 11 + p11 - ringPhase * 0.85) * 0.0085 +
          Math.sin(ang * 13 + p13 + ringPhase * 1.15) * 0.0065) *
        outerRadius;

      const rad = ringRadii[r] * baseWobble + cragRad;
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;

      // Multi-frequency craggy height relief across all six harmonics + angular rock ridges
      const rawHNoise =
        Math.sin(ang * 2 + p2 + ringPhase * 0.5) * 0.24 +
        Math.cos(ang * 3 + p3 - ringPhase * 0.65) * 0.22 +
        Math.sin(ang * 5 + p5 + ringPhase * 0.9) * 0.2 +
        Math.cos(ang * 7 + p7 + ringPhase * 1.2) * 0.16 +
        Math.sin(ang * 11 + p11 - ringPhase * 1.35) * 0.12 +
        Math.cos(ang * 13 + p13 + ringPhase * 1.5) * 0.1;

      // Sharp rock-ledge quantization & faceted ridges on crest/terrace/shoulder
      const cragShape =
        r >= 2 && r <= 4
          ? Math.sign(rawHNoise) * Math.pow(Math.abs(rawHNoise), 0.72) +
            ((s + r) % 2 === 0 ? 0.06 : -0.06)
          : rawHNoise;
      const y = ringHeights[r] + cragShape * heightAmp;

      positions[ptr] = x;
      positions[ptr + 1] = y;
      positions[ptr + 2] = z;

      // High-contrast mottled basalt, ochre mineral crust, travertine shelves, and mossy crevices
      const mottle = clamp01(
        0.5 +
          Math.sin(ang * 3 + p3 + r * 1.1) * 0.26 +
          Math.cos(ang * 7 + p7 - r * 1.6) * 0.22 +
          Math.sin(ang * 13 + p13 + r * 2.1) * 0.16,
      );
      const mineralStreak = clamp01(
        0.5 +
          Math.cos(ang * 5 + p5 + r * 0.8) * 0.32 +
          Math.sin(ang * 11 + p11 + r * 1.4) * 0.26,
      );
      const crevice = clamp01(-rawHNoise * 1.35 + 0.3);

      if (r === 0) {
        scratch.copy(colorWetBasalt).lerp(colorOchreCrust, 0.08 + mineralStreak * 0.2);
      } else if (r === 1) {
        scratch
          .copy(colorWetBasalt)
          .lerp(colorOchreCrust, 0.25 + mineralStreak * 0.42)
          .lerp(colorTravertine, mottle * 0.12);
      } else if (r === 2) {
        scratch
          .copy(colorOuterBasalt)
          .lerp(colorTravertine, 0.3 + mottle * 0.35)
          .lerp(colorOchreCrust, mineralStreak * 0.42)
          .lerp(colorWetBasalt, crevice * 0.42)
          .lerp(colorMossCrevice, crevice * mottle * 0.25);
      } else if (r === 3) {
        scratch
          .copy(colorOuterBasalt)
          .lerp(colorTravertine, 0.25 + mottle * 0.32)
          .lerp(colorOchreCrust, mineralStreak * 0.22)
          .lerp(colorMossCrevice, crevice * 0.55);
      } else if (r === 4) {
        scratch
          .copy(colorOuterBasalt)
          .lerp(colorTravertine, mottle * 0.22)
          .lerp(colorMossCrevice, 0.26 + crevice * 0.48);
      } else {
        scratch
          .copy(colorOuterBasalt)
          .lerp(colorWetBasalt, 0.35 + crevice * 0.22)
          .lerp(colorMossCrevice, mottle * 0.22);
      }

      // Crisp micro-facet contrast so angular volcanic rock faces pop against dark fissures
      const ridgeShade = 0.72 + clamp01(0.5 + rawHNoise * 0.65) * 0.42;
      colors[ptr] = clamp01(scratch.r * ridgeShade);
      colors[ptr + 1] = clamp01(scratch.g * ridgeShade);
      colors[ptr + 2] = clamp01(scratch.b * ridgeShade);
      ptr += 3;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < rings - 1; r += 1) {
    const row = r * segments;
    const nextRow = (r + 1) * segments;
    for (let s = 0; s < segments; s += 1) {
      const nextS = (s + 1) % segments;
      const a = row + s;
      const b = row + nextS;
      const c = nextRow + s;
      const d = nextRow + nextS;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createCalderaGlowMaterial(era: EraConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uGlowStrength: { value: 0.65 },
      uFogColor: { value: new THREE.Color(era.atmosphere.fogColor) },
      uFogDensity: { value: era.atmosphere.fogDensity },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vFogDepth;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vFogDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uGlowStrength;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying vec2 vUv;
      varying float vFogDepth;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        vec2 centered = (vUv - 0.5) * 2.0;
        float r = length(centered);
        if (r > 1.0) discard;

        vec2 p = centered * 4.5;
        float n1 = noise2(p + vec2(uTime * 0.06, -uTime * 0.04));
        float n2 = noise2(p * 2.1 - vec2(uTime * 0.09, uTime * 0.05));
        float crack = 1.0 - abs((n1 * 0.62 + n2 * 0.38) * 2.0 - 1.0);
        float veins = pow(clamp(crack, 0.0, 1.0), 4.2);

        float pulse = 0.82 + 0.18 * sin(uTime * 1.15 + n1 * 5.0);
        float coreFade = 1.0 - smoothstep(0.32, 0.98, r);

        vec3 crust = vec3(0.08, 0.06, 0.06);
        vec3 magma = mix(vec3(0.85, 0.14, 0.02), vec3(1.85, 0.72, 0.12), veins);
        vec3 color = mix(crust, magma * pulse * uGlowStrength, veins * 0.92 + coreFade * 0.18);

        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        color = mix(color, uFogColor, clamp(fogFactor * 0.75, 0.0, 0.88));

        float alpha = coreFade * (0.45 + veins * 0.55);
        gl_FragColor = vec4(color, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createHotSpringPoolMaterial(era: EraConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uSkyColor: { value: new THREE.Color(era.atmosphere.skyHorizonColor) },
      uSunColor: { value: new THREE.Color(era.atmosphere.sunColor) },
      uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.4).normalize() },
      uSunIntensity: { value: 1.5 },
      uNightWeight: { value: 0 },
      uFogColor: { value: new THREE.Color(era.atmosphere.fogColor) },
      uFogDensity: { value: era.atmosphere.fogDensity },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying float vFogDepth;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vec4 mvPos = viewMatrix * wp;
        vFogDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSkyColor;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      uniform float uSunIntensity;
      uniform float uNightWeight;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying float vFogDepth;

      void main() {
        vec2 c = (vUv - 0.5) * 2.0;
        float r = length(c);
        if (r > 1.0) discard;

        // Gentle concentric geothermal upwelling ripples
        float ripple = sin(r * 18.0 - uTime * 2.1) * 0.5 + 0.5;
        float rimGlow = smoothstep(0.68, 0.98, r);

        // Deep muted geothermal mineral teal center -> jade mid -> warm mineral rim
        vec3 deepTeal = vec3(0.032, 0.23, 0.27);
        vec3 jadeMid = vec3(0.075, 0.40, 0.42);
        vec3 mineralRim = vec3(0.42, 0.36, 0.24);

        vec3 baseColor = mix(deepTeal, jadeMid, smoothstep(0.12, 0.72, r));
        baseColor += vec3(0.015, 0.045, 0.042) * ripple * (1.0 - r);
        baseColor = mix(baseColor, mineralRim, rimGlow * 0.58);

        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 N = normalize(vec3(c.x * 0.07 * sin(r * 16.0 - uTime * 2.1), 1.0, c.y * 0.07 * cos(r * 16.0 - uTime * 2.1)));
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6);
        vec3 H = normalize(normalize(uSunDir) + V);
        float spec = pow(max(dot(N, H), 0.0), 48.0) * uSunIntensity * 0.22;

        float dayScale = mix(0.84, 0.30, uNightWeight);
        vec3 col = baseColor * dayScale + uSkyColor * fresnel * 0.14 + uSunColor * spec;
        // Subtle mineral sheen at twilight/night
        col += vec3(0.012, 0.055, 0.06) * (1.0 - rimGlow) * (0.15 + uNightWeight * 0.30);

        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));
        col = min(col, vec3(0.68));

        float alpha = mix(0.84, 0.68, smoothstep(0.15, 0.85, r)) * (1.0 - smoothstep(0.86, 1.0, r));
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createGeothermalSteamMaterial(era: EraConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uSunColor: { value: new THREE.Color(era.atmosphere.sunColor) },
      uSkyColor: { value: new THREE.Color(era.atmosphere.skyHorizonColor) },
      uFogColor: { value: new THREE.Color(era.atmosphere.fogColor) },
      uFogDensity: { value: era.atmosphere.fogDensity },
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      varying vec3 vNormalDir;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;
      varying float vAlpha;
      varying float vFogDepth;

      void main() {
        vAlpha = aAlpha;
        mat4 instMat = modelMatrix * instanceMatrix;
        vec4 worldPos = instMat * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vNormalDir = normalize(mat3(instMat) * position);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        vec4 mvPos = viewMatrix * worldPos;
        vFogDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying vec3 vNormalDir;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;
      varying float vAlpha;
      varying float vFogDepth;

      float hash31(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }

      float wispNoise(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = mix(
          mix(hash31(i), hash31(i + vec3(1.0, 0.0, 0.0)), f.x),
          mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x),
          f.y
        );
        float b = mix(
          mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x),
          mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x),
          f.y
        );
        return mix(a, b, f.z);
      }

      void main() {
        float softEdge = pow(max(dot(normalize(vNormalDir), normalize(vViewDir)), 0.0), 2.15);
        vec3 sampleP = vWorldPos * 0.65 - vec3(0.0, uTime * 0.45, 0.0);
        float billow = wispNoise(sampleP) * 0.65 + wispNoise(sampleP * 2.2) * 0.35;
        float breakup = smoothstep(0.24, 0.84, billow);
        float alpha = softEdge * breakup * vAlpha * 1.25;
        if (alpha < 0.005) discard;

        vec3 steamCol = mix(uSkyColor * 0.92, vec3(0.95, 0.97, 0.98), 0.55) + uSunColor * 0.22;
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        steamCol = mix(steamCol, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(steamCol, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
