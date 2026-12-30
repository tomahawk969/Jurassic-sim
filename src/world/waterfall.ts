import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type {
  EraConfig,
  QualityLevel,
  QualityPresetConfig,
  WeatherState,
} from '../data/types';
import type { SkyAtmosphereOutput } from './sky';
import { TerrainSystem, type RiverPathNode } from './terrain';

interface MistPuffRecord {
  anchorX: number;
  anchorY: number;
  anchorZ: number;
  phaseOffset: number;
  cycleDuration: number;
  riseHeight: number;
  baseRadius: number;
  maxRadius: number;
  spreadX: number;
  spreadZ: number;
}

const MAX_MIST_PUFFS = 38;
const MIST_BUDGET: Record<QualityLevel, number> = {
  low: 14,
  medium: 24,
  high: 38,
};

/**
 * Renders the highland headwater waterfall & stepped whitewater rapids where
 * the carved river gorge plunges down from the valley rim into the flat lake river:
 * - Terrain-hugging animated cascade water ribbon (fast UV-scroll whitewater shader)
 * - Wet dark moss-framed cascade rocks flanking ledges and plunge pool
 * - Sunlit billowing mist spray plume rising at the plunge pool base
 */
export class HeadwaterWaterfall {
  readonly group = new THREE.Group();

  private readonly cascadeGeometry: THREE.BufferGeometry;
  private readonly cascadeMaterial: THREE.ShaderMaterial;
  private readonly cascadeMesh: THREE.Mesh;

  private readonly rockGeometry: THREE.BufferGeometry;
  private readonly rockMaterial: THREE.MeshStandardMaterial;
  private readonly rockMesh: THREE.InstancedMesh;
  private readonly rockCount: number;

  private readonly mistGeometry: THREE.IcosahedronGeometry;
  private readonly mistMaterial: THREE.ShaderMaterial;
  private readonly mistMesh: THREE.InstancedMesh;
  private readonly mistAlphaArray: Float32Array;
  private readonly mistAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly mistPuffs: MistPuffRecord[] = [];
  private activeMistCount = MAX_MIST_PUFFS;

  private readonly viewPosition = new THREE.Vector3();
  private readonly viewLookAt = new THREE.Vector3();
  private readonly plungeCenter = new THREE.Vector3();

  private readonly tempPos = new THREE.Vector3();
  private readonly tempEuler = new THREE.Euler();
  private readonly tempQuat = new THREE.Quaternion();
  private readonly tempScale = new THREE.Vector3();
  private readonly tempMat = new THREE.Matrix4();

  constructor(
    terrain: TerrainSystem,
    era: EraConfig,
    seed: string,
    quality: QualityPresetConfig,
  ) {
    this.group.name = 'HeadwaterWaterfall';

    const rng = new SeededRandom(`${seed}::waterfall::${era.id}`);
    const river = terrain.getRiverPath();
    const palette = terrain.getSoilPalette();

    // Extract the highland drop segment (from upper rim gorge down into valley river level)
    const dropNodes = this.selectCascadeSegment(terrain, river);

    const { geometry, plungePos, midPos, downstreamDir, rockSites } =
      this.buildCascadeGeometry(terrain, dropNodes, rng.fork('cascade'));

    this.plungeCenter.copy(plungePos);
    // Anchor the tour camera directly over a real open downstream river node so it never
    // clips into a curving gorge cliff wall and frames the full canyon vista.
    const lastDropT = dropNodes[dropNodes.length - 1]?.t ?? 0.24;
    let openRiverNode = river[Math.min(river.length - 1, Math.floor(river.length * 0.36))];
    for (let i = 0; i < river.length; i += 1) {
      if (river[i].t >= Math.min(0.85, lastDropT + 0.12)) {
        openRiverNode = river[i];
        break;
      }
    }
    this.viewLookAt.set(midPos.x, midPos.y + 0.5, midPos.z);
    const camX = openRiverNode ? openRiverNode.x : plungePos.x + downstreamDir.x * 32;
    const camZ = openRiverNode ? openRiverNode.z : plungePos.z + downstreamDir.z * 32;
    const camGround = terrain.getHeightAt(camX, camZ);
    this.viewPosition.set(
      camX,
      Math.max(camGround + 12.5, terrain.waterLevel + 15.5),
      camZ,
    );

    this.cascadeGeometry = geometry;
    this.cascadeMaterial = createCascadeShaderMaterial(era);
    this.cascadeMesh = new THREE.Mesh(this.cascadeGeometry, this.cascadeMaterial);
    this.cascadeMesh.name = 'WaterfallCascade';
    this.cascadeMesh.renderOrder = 3;
    this.cascadeMesh.castShadow = false;
    this.cascadeMesh.receiveShadow = false;
    this.group.add(this.cascadeMesh);

    // Wet framing boulders along waterfall walls & plunge pool rim
    this.rockGeometry = createWetCascadeRockGeometry();
    this.rockMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42, // glistening wet cascade rock
      metalness: 0.05,
      flatShading: true,
    });
    this.rockCount = rockSites.length;
    this.rockMesh = new THREE.InstancedMesh(
      this.rockGeometry,
      this.rockMaterial,
      Math.max(1, this.rockCount),
    );
    this.rockMesh.name = 'WaterfallRocks';
    this.rockMesh.receiveShadow = true;
    const rockTint = palette.rock.clone().multiplyScalar(0.68);
    const color = new THREE.Color();
    for (let i = 0; i < rockSites.length; i += 1) {
      const r = rockSites[i];
      this.tempPos.set(r.x, r.y, r.z);
      this.tempEuler.set(r.rx, r.ry, r.rz);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(r.sx, r.sy, r.sz);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.rockMesh.setMatrixAt(i, this.tempMat);
      color.copy(rockTint).multiplyScalar(r.shade);
      this.rockMesh.setColorAt(i, color);
    }
    this.rockMesh.count = this.rockCount;
    this.rockMesh.instanceMatrix.needsUpdate = true;
    if (this.rockMesh.instanceColor) {
      this.rockMesh.instanceColor.needsUpdate = true;
    }
    this.group.add(this.rockMesh);

    // Plunge pool mist spray plume
    this.mistGeometry = new THREE.IcosahedronGeometry(1, 1);
    this.mistAlphaArray = new Float32Array(MAX_MIST_PUFFS);
    this.mistAlphaAttr = new THREE.InstancedBufferAttribute(this.mistAlphaArray, 1);
    this.mistAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.mistGeometry.setAttribute('aAlpha', this.mistAlphaAttr);
    this.mistMaterial = createWaterfallMistMaterial(era);
    this.mistMesh = new THREE.InstancedMesh(
      this.mistGeometry,
      this.mistMaterial,
      MAX_MIST_PUFFS,
    );
    this.mistMesh.name = 'WaterfallMist';
    this.mistMesh.frustumCulled = false;
    this.mistMesh.renderOrder = 4;
    this.mistMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const mistRng = rng.fork('mist');
    for (let i = 0; i < MAX_MIST_PUFFS; i += 1) {
      // Distribute 70% around plunge pool base, 30% along mid-cascade ledges
      const atBase = i < Math.floor(MAX_MIST_PUFFS * 0.72);
      const anchor = atBase ? plungePos : midPos;
      this.mistPuffs.push({
        anchorX: anchor.x + mistRng.range(-4.5, 4.5),
        anchorY: anchor.y + (atBase ? 0.25 : 0.6),
        anchorZ: anchor.z + mistRng.range(-4.5, 4.5),
        phaseOffset: mistRng.next(),
        cycleDuration: mistRng.range(2.6, 4.8),
        riseHeight: atBase ? mistRng.range(3.6, 7.2) : mistRng.range(2.2, 4.5),
        baseRadius: atBase ? mistRng.range(1.4, 2.3) : mistRng.range(0.95, 1.6),
        maxRadius: atBase ? mistRng.range(3.6, 5.8) : mistRng.range(2.4, 3.8),
        spreadX: downstreamDir.x * mistRng.range(1.2, 3.6) + mistRng.range(-1.4, 1.4),
        spreadZ: downstreamDir.z * mistRng.range(1.2, 3.6) + mistRng.range(-1.4, 1.4),
      });
    }
    this.group.add(this.mistMesh);

    this.applyQuality(quality);
  }

  getViewPose(): { position: THREE.Vector3; lookAt: THREE.Vector3 } {
    return {
      position: this.viewPosition.clone(),
      lookAt: this.viewLookAt.clone(),
    };
  }

  getPlungePosition(): THREE.Vector3 {
    return this.plungeCenter.clone();
  }

  applyQuality(quality: QualityPresetConfig): void {
    this.activeMistCount = MIST_BUDGET[quality.level];
    this.mistMesh.count = this.activeMistCount;
    this.rockMesh.castShadow = quality.level === 'high';
  }

  update(
    simTimeSeconds: number,
    weather: WeatherState,
    atmosphere: SkyAtmosphereOutput,
    sunDirection: THREE.Vector3,
    waterLevelOffset = 0,
    fogColorOverride?: THREE.Color,
    fogDensityOverride?: number,
  ): void {
    const activeFogColor = fogColorOverride ?? atmosphere.fogColor;
    const activeFogDensity = fogDensityOverride ?? atmosphere.fogDensity;
    const cu = this.cascadeMaterial.uniforms;
    cu.uTime.value = simTimeSeconds;
    cu.uFlowBoost.value = 1.0 + weather.rainIntensity * 0.45 + Math.max(0, waterLevelOffset) * 0.35;
    (cu.uSkyColor.value as THREE.Color).copy(atmosphere.skyHorizonColor);
    (cu.uSunColor.value as THREE.Color).copy(atmosphere.sunColor);
    (cu.uSunDir.value as THREE.Vector3).copy(sunDirection);
    cu.uSunIntensity.value = atmosphere.sunIntensity;
    (cu.uFogColor.value as THREE.Color).copy(activeFogColor);
    cu.uFogDensity.value = activeFogDensity;

    // Animate billowing waterfall mist spray
    const windX = weather.windDirectionX * (0.4 + weather.windStrength * 0.9);
    const windZ = weather.windDirectionZ * (0.4 + weather.windStrength * 0.9);
    const wetBoost = 0.95 + weather.rainIntensity * 0.35;

    for (let i = 0; i < this.activeMistCount; i += 1) {
      const p = this.mistPuffs[i];
      const rawT = (simTimeSeconds / p.cycleDuration + p.phaseOffset) % 1;
      const t = rawT < 0 ? rawT + 1 : rawT;

      const x = p.anchorX + p.spreadX * t + windX * t * t * 2.4;
      const y = p.anchorY + Math.pow(t, 0.78) * p.riseHeight + waterLevelOffset * 0.5;
      const z = p.anchorZ + p.spreadZ * t + windZ * t * t * 2.4;

      const rad = THREE.MathUtils.lerp(p.baseRadius, p.maxRadius, Math.pow(t, 0.55));
      this.tempPos.set(x, y, z);
      this.tempEuler.set(t * 0.7, t * 1.1, t * 0.4);
      this.tempQuat.setFromEuler(this.tempEuler);
      this.tempScale.set(rad, rad * 0.68, rad);
      this.tempMat.compose(this.tempPos, this.tempQuat, this.tempScale);
      this.mistMesh.setMatrixAt(i, this.tempMat);

      const fadeIn = smoothstep(0.0, 0.2, t);
      const fadeOut = 1.0 - smoothstep(0.38, 1.0, t);
      this.mistAlphaArray[i] = 0.09 * fadeIn * fadeOut * wetBoost;
    }

    this.mistMesh.instanceMatrix.needsUpdate = true;
    this.mistAlphaAttr.needsUpdate = true;

    const mu = this.mistMaterial.uniforms;
    (mu.uSunColor.value as THREE.Color)
      .copy(atmosphere.sunColor)
      .multiplyScalar(0.18 + atmosphere.sunIntensity * 0.2);
    (mu.uSkyColor.value as THREE.Color).copy(atmosphere.skyHorizonColor);
    (mu.uFogColor.value as THREE.Color).copy(activeFogColor);
    mu.uFogDensity.value = activeFogDensity;
  }

  dispose(): void {
    this.cascadeGeometry.dispose();
    this.cascadeMaterial.dispose();
    this.rockGeometry.dispose();
    this.rockMaterial.dispose();
    this.rockMesh.dispose();
    this.mistGeometry.dispose();
    this.mistMaterial.dispose();
    this.mistMesh.dispose();
  }

  private selectCascadeSegment(
    terrain: TerrainSystem,
    river: readonly RiverPathNode[],
  ): RiverPathNode[] {
    const waterY = terrain.waterLevel;
    const selected: RiverPathNode[] = [];
    for (let i = 0; i < river.length; i += 1) {
      const node = river[i];
      if (node.t < 0.045) continue;
      const h = terrain.getHeightAt(node.x, node.z);
      selected.push(node);
      if (node.t >= 0.24 && h <= waterY - 0.1) {
        break;
      }
      if (node.t >= 0.30) {
        break;
      }
    }
    if (selected.length < 4) {
      return river.slice(3, Math.min(river.length, 20));
    }
    return selected;
  }

  private buildCascadeGeometry(
    terrain: TerrainSystem,
    nodes: readonly RiverPathNode[],
    rng: SeededRandom,
  ): {
    geometry: THREE.BufferGeometry;
    plungePos: THREE.Vector3;
    midPos: THREE.Vector3;
    downstreamDir: THREE.Vector3;
    rockSites: Array<{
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
    }>;
  } {
    const waterY = terrain.waterLevel;
    const lengthSteps = 44;
    const widthSteps = 8;
    const cols = widthSteps + 1;
    const vertexCount = (lengthSteps + 1) * cols;

    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const slopes = new Float32Array(vertexCount);

    const centerPoints: THREE.Vector3[] = [];
    const rockSites: Array<{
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
    }> = [];

    let plungePos = new THREE.Vector3();
    let foundPlunge = false;

    for (let row = 0; row <= lengthSteps; row += 1) {
      const v = row / lengthSteps; // 0 = upper headwater, 1 = plunge into valley river
      const fIdx = v * (nodes.length - 1);
      const i0 = Math.min(nodes.length - 2, Math.floor(fIdx));
      const frac = fIdx - i0;
      const a = nodes[i0];
      const b = nodes[i0 + 1];

      const cx = a.x + (b.x - a.x) * frac;
      const cz = a.z + (b.z - a.z) * frac;
      const tx = a.tx + (b.tx - a.tx) * frac;
      const tz = a.tz + (b.tz - a.tz) * frac;
      const tLen = Math.hypot(tx, tz) || 1;
      const dirX = tx / tLen;
      const dirZ = tz / tLen;
      const perpX = -dirZ;
      const perpZ = dirX;

      const halfW = (a.halfWidth + (b.halfWidth - a.halfWidth) * frac) * (0.76 + 0.24 * v);
      const centerGroundY = terrain.getHeightAt(cx, cz);

      // Gentle stepped cascade terrace profile so water drops over rocky shelves
      const stepWave = Math.sin(v * Math.PI * 5.0) * 0.22 * (1 - smoothstep(0.75, 1.0, v));
      const baseSurfaceY = Math.max(waterY + 0.04, centerGroundY + 0.34 + stepWave);
      centerPoints.push(new THREE.Vector3(cx, baseSurfaceY, cz));

      if (!foundPlunge && baseSurfaceY <= waterY + 0.65) {
        plungePos.set(cx, waterY, cz);
        foundPlunge = true;
      }

      // Estimate local downhill pitch for slope-driven whitewater foam
      const aheadY = terrain.getHeightAt(cx + dirX * 2.2, cz + dirZ * 2.2);
      const localDrop = clamp01((centerGroundY - aheadY) / 1.4);

      for (let col = 0; col < cols; col += 1) {
        const u = col / widthSteps; // 0..1 across width
        const side = (u - 0.5) * 2.0; // -1..+1
        const wx = cx + perpX * side * halfW;
        const wz = cz + perpZ * side * halfW;

        const groundY = terrain.getHeightAt(wx, wz);
        // Slightly arched center stream that hugs outer rocky banks without clipping underground
        const bankLift = side * side * 0.14;
        const wy = Math.max(baseSurfaceY + bankLift, groundY + 0.16);

        const idx = row * cols + col;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;

        uvs[idx * 2] = u;
        uvs[idx * 2 + 1] = v * 4.5; // tiled along cascade length

        slopes[idx] = localDrop;
      }

      // Place wet boulders framing both walls of the waterfall & plunge pool
      if (row % 3 === 1 && row < lengthSteps - 2) {
        for (const sideSign of [-1, 1]) {
          const offset = halfW * rng.range(0.88, 1.24);
          const rx = cx + perpX * sideSign * offset;
          const rz = cz + perpZ * sideSign * offset;
          const ry = terrain.getHeightAt(rx, rz);
          const s = rng.range(1.15, 2.55);
          rockSites.push({
            x: rx,
            y: ry - s * 0.25,
            z: rz,
            sx: s * rng.range(0.85, 1.3),
            sy: s * rng.range(0.65, 1.1),
            sz: s * rng.range(0.85, 1.25),
            rx: rng.range(-0.2, 0.2),
            ry: rng.range(0, Math.PI * 2),
            rz: rng.range(-0.2, 0.2),
            shade: rng.range(0.7, 1.15),
          });
        }
      }
    }

    if (!foundPlunge) {
      const last = centerPoints[centerPoints.length - 1];
      plungePos = new THREE.Vector3(last.x, waterY, last.z);
    }

    const midPos = centerPoints[Math.floor(centerPoints.length * 0.45)].clone();
    const lastNode = nodes[nodes.length - 1];
    const downstreamDir = new THREE.Vector3(lastNode.tx, 0, lastNode.tz).normalize();

    const indices: number[] = [];
    for (let row = 0; row < lengthSteps; row += 1) {
      for (let col = 0; col < widthSteps; col += 1) {
        const a = row * cols + col;
        const b = a + 1;
        const c = (row + 1) * cols + col;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('aSlope', new THREE.BufferAttribute(slopes, 1));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    return { geometry, plungePos, midPos, downstreamDir, rockSites };
  }
}

function createWetCascadeRockGeometry(): THREE.BufferGeometry {
  const geo = new THREE.DodecahedronGeometry(1, 1);
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const k = 1 + Math.sin(x * 4.2 + z * 3.1) * 0.12;
    pos.setXYZ(i, x * k, y * 0.85, z * k);
    const moss = clamp01(y * 0.9);
    const base = clamp01(0.45 + y * 0.35);
    colors[i * 3] = base * (1 - moss * 0.28);
    colors[i * 3 + 1] = base * (1 + moss * 0.14);
    colors[i * 3 + 2] = base * (1 - moss * 0.24);
  }
  geo.computeVertexNormals();
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function createCascadeShaderMaterial(era: EraConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uFlowBoost: { value: 1.0 },
      uSkyColor: { value: new THREE.Color(era.atmosphere.skyHorizonColor) },
      uSunColor: { value: new THREE.Color(era.atmosphere.sunColor) },
      uSunDir: { value: new THREE.Vector3(0.4, 0.75, 0.4).normalize() },
      uSunIntensity: { value: 1.5 },
      uFogColor: { value: new THREE.Color(era.atmosphere.fogColor) },
      uFogDensity: { value: era.atmosphere.fogDensity },
    },
    vertexShader: /* glsl */ `
      attribute float aSlope;
      varying vec2 vUv;
      varying float vSlope;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vFogDepth;

      void main() {
        vUv = uv;
        vSlope = aSlope;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vec4 mvPos = viewMatrix * wp;
        vFogDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uFlowBoost;
      uniform vec3 uSkyColor;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      uniform float uSunIntensity;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying vec2 vUv;
      varying float vSlope;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vFogDepth;

      float hash21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.5);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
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
        float flowT = uTime * 1.85 * uFlowBoost;
        // Stretched longitudinal whitewater streaks racing downhill
        vec2 uv1 = vec2(vUv.x * 7.5, vUv.y * 2.2 - flowT);
        vec2 uv2 = vec2(vUv.x * 13.0 + 1.7, vUv.y * 3.6 - flowT * 1.48);

        float n1 = vnoise(uv1);
        float n2 = vnoise(uv2);
        float streaks = n1 * 0.58 + n2 * 0.42;

        float edgeMask = 1.0 - smoothstep(0.62, 1.0, abs(vUv.x - 0.5) * 2.0);
        float headFade = smoothstep(0.0, 0.35, vUv.y);
        float tailFade = 1.0 - smoothstep(3.85, 4.5, vUv.y);

        float foam = smoothstep(0.42 - vSlope * 0.22, 0.84 - vSlope * 0.14, streaks);
        foam = clamp(foam + vSlope * 0.22, 0.0, 0.92);

        vec3 aeratedWater = vec3(0.08, 0.28, 0.34);
        vec3 foamWhite = mix(vec3(0.58, 0.68, 0.72), uSunColor, 0.14);

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);
        vec3 H = normalize(normalize(uSunDir) + V);
        float spec = pow(max(dot(N, H), 0.0), 48.0) * uSunIntensity * 0.22;

        float lightMul = 0.24 + clamp(uSunIntensity / 2.0, 0.0, 1.0) * 0.56;
        vec3 col = mix(aeratedWater, foamWhite, foam) * lightMul;
        col += uSkyColor * fresnel * 0.18 + uSunColor * spec;
        // Clamp below bloom threshold so turquoise streaks and foam stay crisp on High preset
        col = min(col, vec3(0.82));

        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        float alpha = edgeMask * headFade * tailFade * (0.56 + foam * 0.34);
        if (alpha < 0.01) discard;

        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createWaterfallMistMaterial(era: EraConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunColor: { value: new THREE.Color(era.atmosphere.sunColor) },
      uSkyColor: { value: new THREE.Color(era.atmosphere.skyHorizonColor) },
      uFogColor: { value: new THREE.Color(era.atmosphere.fogColor) },
      uFogDensity: { value: era.atmosphere.fogDensity },
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      varying vec3 vNormalDir;
      varying vec3 vViewDir;
      varying float vAlpha;
      varying float vFogDepth;

      void main() {
        vAlpha = aAlpha;
        mat4 instMat = modelMatrix * instanceMatrix;
        vec4 wp = instMat * vec4(position, 1.0);
        vNormalDir = normalize(mat3(instMat) * position);
        vViewDir = normalize(cameraPosition - wp.xyz);
        vec4 mvPos = viewMatrix * wp;
        vFogDepth = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;

      varying vec3 vNormalDir;
      varying vec3 vViewDir;
      varying float vAlpha;
      varying float vFogDepth;

      void main() {
        float soft = pow(max(dot(normalize(vNormalDir), normalize(vViewDir)), 0.0), 2.25);
        float alpha = soft * vAlpha;
        if (alpha < 0.005) discard;

        vec3 ambientMist = mix(uSkyColor, uFogColor, 0.36) * 0.80;
        vec3 col = mix(ambientMist, vec3(0.66, 0.73, 0.78), 0.44) + uSunColor * 0.10;
        col = min(col, vec3(0.74));
        float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

        gl_FragColor = vec4(col, alpha);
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
