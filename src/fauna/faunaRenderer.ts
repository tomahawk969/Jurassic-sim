import { makeHide, dress } from './hide';
import { prepareLegs, poseLegs } from './limbMotion';
import { strideMetres } from './gait';
import * as THREE from 'three';
import type {
  EraConfig,
  FaunaAIState,
  FaunaRecord,
  FaunaSpeciesConfig,
  QualityPresetConfig,
} from '../data/types';
import type { FaunaSimulation } from './faunaSimulation';
import { getFaunaSpeciesForEra } from './faunaRegistry';
import {
  cloneLoadedSpeciesScene,
  disposeLoadedSpeciesModel,
  findAnimationClip,
  loadModelManifest,
  loadSpeciesModel,
  type LoadedSpeciesModel,
} from './modelManifest';
import { createProceduralDinoParts, type ProceduralRigParts } from './proceduralDinos';

interface GltfAnimalInstance {
  slotIndex: number;
  animalId: number;
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<FaunaAIState | 'idle', THREE.AnimationAction>>;
  activeState: FaunaAIState | 'idle' | null;
}

interface SpeciesRenderBucket {
  species: FaunaSpeciesConfig;
  parts: ProceduralRigParts;
  material: THREE.MeshStandardMaterial;
  bodyMesh: THREE.InstancedMesh;
  neckHeadMesh: THREE.InstancedMesh;
  tailMesh: THREE.InstancedMesh;
  limbsAMesh: THREE.InstancedMesh;
  limbsBMesh: THREE.InstancedMesh;
  visibleCount: number;
  isQuadruped: boolean;
  isBiped: boolean;
  isFlying: boolean;
  // Optional GLTF replacement state (stays null while manifest `enabled: false`).
  gltfModel: LoadedSpeciesModel | null;
  gltfInstances: (GltfAnimalInstance | null)[];
  gltfActiveCount: number;
  // Cached pick sphere radius factor.
  boundingRadiusBase: number;
  pickRadiusBase: number;
  pickCenterYOffset: number;
}

const MAX_RENDER_DIST_LOW = 260;
const MAX_RENDER_DIST_MEDIUM = 340;
const MAX_RENDER_DIST_HIGH = 460;

/**
 * Renders the simulated fauna ecosystem using 5 instanced articulated parts per
 * species at distance, and
 * automatic support for optional GLTF models enabled via
 * `public/assets/models/manifest.json`.
 */
export class FaunaRenderer {
  readonly group = new THREE.Group();

  private readonly simulation: Pick<FaunaSimulation, 'getPoolCapacity' | 'getPool'>;
  private readonly buckets: SpeciesRenderBucket[] = [];
  private readonly bucketBySpeciesId = new Map<string, SpeciesRenderBucket>();
  private readonly capacity: number;
  private readonly maxRenderDistSqByQuality = {
    low: MAX_RENDER_DIST_LOW * MAX_RENDER_DIST_LOW,
    medium: MAX_RENDER_DIST_MEDIUM * MAX_RENDER_DIST_MEDIUM,
    high: MAX_RENDER_DIST_HIGH * MAX_RENDER_DIST_HIGH,
  };

  private readonly selectionRingGeometry: THREE.RingGeometry;
  private readonly selectionRingMaterial: THREE.MeshBasicMaterial;
  private readonly selectionRing: THREE.Mesh;

  // Pre-allocated scratch math objects for zero-allocation per-frame updates.
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly tempSphere = new THREE.Sphere();
  private readonly tempPos = new THREE.Vector3();
  private readonly tempQuat = new THREE.Quaternion();
  private readonly tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tempScale = new THREE.Vector3();
  private readonly tempRootMatrix = new THREE.Matrix4();
  private readonly tempLocalMatrix = new THREE.Matrix4();
  private readonly tempPartMatrix = new THREE.Matrix4();
  private readonly tempColor = new THREE.Color();
  private readonly tempNdc = new THREE.Vector2();
  private readonly raycaster = new THREE.Raycaster();
  private readonly tempHitPoint = new THREE.Vector3();

  private readonly hide = makeHide();
  private quality: QualityPresetConfig;
  private previousSimTime: number | null = null;
  private totalVisibleCount = 0;
  private disposed = false;

  constructor(
    simulation: Pick<FaunaSimulation, 'getPoolCapacity' | 'getPool'>,
    era: EraConfig,
    quality: QualityPresetConfig,
  ) {
    this.simulation = simulation;
    this.quality = quality;
    this.capacity = Math.max(1, simulation.getPoolCapacity());
    this.group.name = 'fauna-layer';

    const speciesList = getFaunaSpeciesForEra(era);
    for (const species of speciesList) {
      const bucket = this.createSpeciesBucket(species);
      this.buckets.push(bucket);
      this.bucketBySpeciesId.set(species.id, bucket);
      this.group.add(
        bucket.bodyMesh,
        bucket.neckHeadMesh,
        bucket.tailMesh,
        bucket.limbsAMesh,
        bucket.limbsBMesh,
      );
    }

    // Subtle translucent ground ring beneath the currently followed/selected animal.
    this.selectionRingGeometry = new THREE.RingGeometry(0.76, 1.0, 28);
    this.selectionRingGeometry.rotateX(-Math.PI * 0.5);
    this.selectionRingMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#7ee8c7'),
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.selectionRing = new THREE.Mesh(this.selectionRingGeometry, this.selectionRingMaterial);
    this.selectionRing.name = 'fauna-selection-ring';
    this.selectionRing.visible = false;
    this.selectionRing.frustumCulled = false;
    this.group.add(this.selectionRing);

    this.applyQuality(quality);
    void this.initOptionalGltfModels();
  }

  private createInstancedPart(
    geometry: THREE.BufferGeometry,
    material: THREE.MeshStandardMaterial,
    label: string,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, this.capacity);
    mesh.name = label;
    if (geometry.morphAttributes.position) {
      // Allocate the full set of rows before applying visibility culling.
      const zero = new THREE.Mesh(geometry, material);
      mesh.setMorphAt(0, zero);
    }
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.castShadow = this.quality.shadowsEnabled;
    mesh.receiveShadow = this.quality.shadowsEnabled;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    // Pre-seed instance colors so per-animal tinting works without reallocating.
    this.tempColor.setRGB(1, 1, 1);
    for (let i = 0; i < this.capacity; i += 1) {
      mesh.setColorAt(i, this.tempColor);
    }
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
    return mesh;
  }

  private createSpeciesBucket(species: FaunaSpeciesConfig): SpeciesRenderBucket {
    const parts = createProceduralDinoParts(species);
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: species.locomotion === 'flying' ? 0.72 : 0.84,
      metalness: 0.04,
      flatShading: false,
      side: THREE.FrontSide,
    });

    const isQuadruped = species.locomotion === 'quadruped';
    const isBiped = species.locomotion === 'biped';
    const isFlying = species.locomotion === 'flying';

    dress(material, this.hide, species.bodyLengthM, isFlying);
    if (!isFlying) {
      prepareLegs(parts.limbsA, parts.pivots.limbsA[1], isQuadruped, isQuadruped);
      prepareLegs(parts.limbsB, parts.pivots.limbsB[1], isQuadruped, false);
    }
    const maxDim = Math.max(species.bodyLengthM, species.bodyHeightM);
    const boundingRadiusBase = isFlying ? Math.max(2.8, maxDim * 1.45) : Math.max(2.2, maxDim * 0.78);
    const pickRadiusBase = isFlying ? Math.max(2.2, maxDim * 0.95) : Math.max(1.25, maxDim * 0.44);
    const pickCenterYOffset = isFlying ? 0.0 : species.bodyHeightM * 0.45;

    return {
      species,
      parts,
      material,
      bodyMesh: this.createInstancedPart(parts.body, material, `fauna-${species.id}-body`),
      neckHeadMesh: this.createInstancedPart(parts.neckHead, material, `fauna-${species.id}-neck`),
      tailMesh: this.createInstancedPart(parts.tail, material, `fauna-${species.id}-tail`),
      limbsAMesh: this.createInstancedPart(parts.limbsA, material, `fauna-${species.id}-limbsA`),
      limbsBMesh: this.createInstancedPart(parts.limbsB, material, `fauna-${species.id}-limbsB`),
      visibleCount: 0,
      isQuadruped,
      isBiped,
      isFlying,
      gltfModel: null,
      gltfInstances: new Array<GltfAnimalInstance | null>(this.capacity).fill(null),
      gltfActiveCount: 0,
      boundingRadiusBase,
      pickRadiusBase,
      pickCenterYOffset,
    };
  }

  /**
   * Loads `manifest.json` and fetches `.glb` files ONLY for species explicitly
   * marked `enabled: true`. Default shipped manifest keeps all disabled so zero
   * network requests fail with 404.
   */
  private async initOptionalGltfModels(): Promise<void> {
    const manifest = await loadModelManifest();
    if (this.disposed) {
      return;
    }

    await Promise.all(
      this.buckets.map(async (bucket) => {
        const entry = manifest[bucket.species.id];
        if (!entry || !entry.enabled) {
          return;
        }
        const loaded = await loadSpeciesModel(bucket.species.id, entry);
        if (!loaded) {
          return;
        }
        if (this.disposed) {
          disposeLoadedSpeciesModel(loaded);
          return;
        }
        const done = new Set<THREE.Material>();
        loaded.scene.traverse((obj) => {
          if (
            obj instanceof THREE.Mesh &&
            obj.material instanceof THREE.MeshStandardMaterial &&
            !obj.material.map &&
            !done.has(obj.material)
          ) {
            dress(obj.material, this.hide, bucket.species.bodyLengthM, bucket.isFlying);
            done.add(obj.material);
          }
        });
        bucket.gltfModel = loaded;
      }),
    );
  }

  /**
   * Updates all active procedural instanced rigs (and optional GLTF mixers)
   * with state-driven hierarchical animations, culling, and selection ring.
   */
  update(
    simTimeSeconds: number,
    realDeltaSeconds: number,
    camera: THREE.PerspectiveCamera,
    selectedAnimalId: number | null,
  ): void {
    if (this.disposed) {
      return;
    }

    // Update camera view frustum once per frame.
    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const camX = camera.position.x;
    const camY = camera.position.y;
    const camZ = camera.position.z;
    const maxDistSq = this.maxRenderDistSqByQuality[this.quality.level];
    const elapsed = simTimeSeconds - (this.previousSimTime ?? simTimeSeconds - realDeltaSeconds);
    this.previousSimTime = simTimeSeconds;
    const safeDelta = Math.max(0, elapsed);

    for (let i = 0; i < this.buckets.length; i += 1) {
      const bucket = this.buckets[i];
      bucket.visibleCount = 0;
      bucket.gltfActiveCount = 0;
    }

    let visibleTotal = 0;
    let selectedRecord: FaunaRecord | null = null;
    let selectedBucket: SpeciesRenderBucket | null = null;

    const pool = this.simulation.getPool();
    for (let i = 0; i < pool.length; i += 1) {
      const record = pool[i];
      // A pooled slot can be reused for a different species between two frames.
      for (const b of this.buckets) {
        if (b.gltfModel && (!record.active || b.species.id !== record.speciesId)) {
          this.hideGltfSlotInBucket(b, i);
        }
      }
      if (!record.active) {
        continue;
      }

      const bucket = this.bucketBySpeciesId.get(record.speciesId);
      if (!bucket) {
        continue;
      }

      if (selectedAnimalId !== null && record.id === selectedAnimalId) {
        selectedRecord = record;
        selectedBucket = bucket;
      }

      // Distance culling before frustum test.
      const dx = record.x - camX;
      const dy = record.y - camY;
      const dz = record.z - camZ;
      const distSq = dx * dx + dy * dy + dz * dz;
      const isSelected = selectedAnimalId === record.id;
      if (!isSelected && distSq > maxDistSq) {
        this.hideGltfSlotInBucket(bucket, i);
        continue;
      }

      // Decay shrink when animal rests peacefully after dying (zero blood/gore).
      const decayShrink =
        record.state === 'die' ? Math.max(0.25, 1.0 - record.decayProgress * 0.72) : 1.0;
      const renderScale = record.scale * decayShrink;

      // Bounding sphere frustum culling.
      this.tempSphere.center.set(
        record.x,
        record.y + bucket.pickCenterYOffset * renderScale,
        record.z,
      );
      this.tempSphere.radius = bucket.boundingRadiusBase * renderScale;
      if (!isSelected && !this.frustum.intersectsSphere(this.tempSphere)) {
        this.hideGltfSlotInBucket(bucket, i);
        continue;
      }

      // Keep distant animals instanced. A wider exit distance avoids flicker.
      const closeDistance =
        Math.max(42, bucket.species.bodyLengthM * 6) *
        this.quality.lodDistanceMultiplier *
        (bucket.gltfInstances[i]?.root.visible ? 1.15 : 1);
      if (bucket.gltfModel && (isSelected || distSq < closeDistance * closeDistance)) {
        this.updateGltfInstance(bucket, i, record, renderScale, safeDelta);
        bucket.gltfActiveCount += 1;
        visibleTotal += 1;
        continue;
      }

      this.hideGltfSlotInBucket(bucket, i);
      this.updateProceduralInstance(bucket, record, renderScale, simTimeSeconds);
      visibleTotal += 1;
    }

    // Flush counts and dirty flags to GPU for each species bucket.
    for (let i = 0; i < this.buckets.length; i += 1) {
      const bucket = this.buckets[i];
      const count = bucket.visibleCount;
      bucket.bodyMesh.count = count;
      bucket.neckHeadMesh.count = count;
      bucket.tailMesh.count = count;
      bucket.limbsAMesh.count = count;
      bucket.limbsBMesh.count = count;

      if (count > 0) {
        bucket.bodyMesh.instanceMatrix.needsUpdate = true;
        bucket.neckHeadMesh.instanceMatrix.needsUpdate = true;
        bucket.tailMesh.instanceMatrix.needsUpdate = true;
        if (bucket.limbsAMesh.morphTexture) bucket.limbsAMesh.morphTexture.needsUpdate = true;
        if (bucket.limbsBMesh.morphTexture) bucket.limbsBMesh.morphTexture.needsUpdate = true;
        bucket.limbsAMesh.instanceMatrix.needsUpdate = true;
        bucket.limbsBMesh.instanceMatrix.needsUpdate = true;

        if (bucket.bodyMesh.instanceColor) bucket.bodyMesh.instanceColor.needsUpdate = true;
        if (bucket.neckHeadMesh.instanceColor) bucket.neckHeadMesh.instanceColor.needsUpdate = true;
        if (bucket.tailMesh.instanceColor) bucket.tailMesh.instanceColor.needsUpdate = true;
        if (bucket.limbsAMesh.instanceColor) bucket.limbsAMesh.instanceColor.needsUpdate = true;
        if (bucket.limbsBMesh.instanceColor) bucket.limbsBMesh.instanceColor.needsUpdate = true;
      }
    }

    this.updateSelectionRing(selectedRecord, selectedBucket, simTimeSeconds);
    this.totalVisibleCount = visibleTotal;
  }

  private updateProceduralInstance(
    bucket: SpeciesRenderBucket,
    record: FaunaRecord,
    renderScale: number,
    simTimeSeconds: number,
  ): void {
    const slot = bucket.visibleCount;
    if (slot >= this.capacity) {
      return;
    }

    const phase = record.animPhase;
    const pivots = bucket.parts.pivots;
    const speed = Math.hypot(record.vx, record.vz);
    const moveFactor = Math.min(1.0, speed / Math.max(0.5, bucket.species.walkSpeedMps));

    let bodyLiftY = 0;
    let bodyPitch = record.pitch;
    let bodyRoll = record.bank;
    let breathY = 1.0;

    let neckPitch = 0;
    let neckYaw = 0;
    let tailPitch = 0;
    let tailYaw = Math.sin(phase * 0.85) * 0.12;
    let limbsAPitch = 0;
    let limbsBPitch = 0;
    let wingLeftRoll = 0;
    let wingRightRoll = 0;

    if (bucket.isFlying) {
      switch (record.state) {
        case 'wander':
        case 'hunt':
        case 'flee': {
          const isGliding = Math.sin(phase * 0.22 + record.id) > 0.35 && record.state === 'wander';
          const flapAmp = record.state === 'flee' || record.state === 'hunt' ? 0.68 : 0.48;
          const flap = isGliding
            ? Math.sin(phase * 0.5) * 0.08 + 0.06
            : Math.sin(phase * 2.1) * flapAmp;
          wingLeftRoll = -flap;
          wingRightRoll = flap;
          bodyLiftY += Math.sin(phase * 2.1 - 0.6) * (isGliding ? 0.04 : 0.18);
          tailPitch = Math.sin(phase * 2.1) * 0.08;
          neckPitch = record.state === 'hunt' ? 0.16 : 0.02;
          break;
        }
        case 'graze':
        case 'drink': {
          const swoopFlap = Math.sin(phase * 2.6) * 0.42;
          wingLeftRoll = -swoopFlap;
          wingRightRoll = swoopFlap;
          neckPitch = 0.42 + Math.sin(phase * 3.8) * 0.1;
          bodyPitch += 0.12;
          break;
        }
        case 'sleep': {
          // Perched resting pose with wings gently folded downward.
          wingLeftRoll = 0.72;
          wingRightRoll = -0.72;
          bodyLiftY = -0.18;
          neckPitch = 0.24;
          tailPitch = -0.12;
          breathY = 1.0 + Math.sin(phase * 0.9) * 0.035;
          break;
        }
        case 'reproduce': {
          const flap = Math.sin(phase * 1.6) * 0.32;
          wingLeftRoll = -flap;
          wingRightRoll = flap;
          neckPitch = -0.18 + Math.sin(phase * 2.8) * 0.12;
          neckYaw = Math.sin(phase * 1.4) * 0.22;
          break;
        }
        case 'die': {
          bodyLiftY = -0.12;
          bodyRoll = 1.25;
          wingLeftRoll = 0.55;
          wingRightRoll = -0.55;
          neckPitch = 0.3;
          tailYaw = 0.15;
          break;
        }
      }
    } else {
      // Terrestrial quadruped & biped state animations.
      switch (record.state) {
        case 'wander':
        case 'hunt':
        case 'flee': {
          const cycle = record.stridePhase * 2 * Math.PI;
          const sprint = record.state !== 'wander';
          const step = moveFactor * (sprint ? 1.3 : 1);
          tailYaw = Math.sin(cycle - 0.6) * 0.095 * step;
          tailPitch = Math.sin(phase * 0.62) * 0.026;
          neckPitch = Math.sin(2 * cycle + 0.48) * 0.036 * step + (sprint ? 0.08 : 0);
          neckYaw = Math.sin(phase * 0.53) * 0.05;
          bodyLiftY =
            (0.5 - 0.5 * Math.cos(2 * cycle)) * step * bucket.parts.pivots.limbsB[1] * 0.028;
          break;
        }
        case 'graze':
        case 'drink': {
          const isTallSauropod = bucket.species.archetype === 'brachiosaurus';
          const isLowHeaded =
            bucket.species.archetype === 'ankylosaurus' ||
            bucket.species.archetype === 'triceratops' ||
            bucket.species.archetype === 'postosuchus';
          const dipTarget =
            record.state === 'drink'
              ? isTallSauropod
                ? 0.96
                : isLowHeaded
                  ? 0.34
                  : 0.72
              : isTallSauropod
                ? 0.28
                : isLowHeaded
                  ? 0.26
                  : 0.62;
          const chewBob = Math.sin(phase * 3.1) * (isLowHeaded ? 0.05 : 0.08);
          neckPitch = dipTarget + chewBob;
          neckYaw = Math.sin(phase * 1.2) * 0.16;
          tailYaw = Math.sin(phase * 0.7) * 0.09;
          break;
        }
        case 'sleep': {
          const heightDrop = bucket.species.bodyHeightM * (bucket.isQuadruped ? 0.26 : 0.36);
          bodyLiftY = -Math.min(heightDrop, 1.45);
          limbsAPitch = -0.85;
          limbsBPitch = 0.85;
          neckPitch = 0.32;
          neckYaw = 0.18;
          tailPitch = -0.08;
          tailYaw = 0.16;
          breathY = 1.0 + Math.sin(simTimeSeconds * 1.3 + record.id) * 0.028;
          break;
        }
        case 'reproduce': {
          neckPitch = -0.22 + Math.sin(phase * 2.6) * 0.12;
          neckYaw = Math.sin(phase * 1.8) * 0.22;
          tailYaw = Math.sin(phase * 2.1) * 0.2;
          bodyLiftY = Math.abs(Math.sin(phase * 1.4)) * 0.06;
          break;
        }
        case 'die': {
          // Peaceful side-resting posture with zero gore or harsh visuals.
          const sideSign = record.id % 2 === 0 ? 1 : -1;
          bodyRoll = sideSign * 1.32;
          bodyLiftY = bucket.species.bodyRadiusM * 0.42;
          limbsAPitch = 0.24;
          limbsBPitch = -0.18;
          neckPitch = 0.2;
          tailYaw = sideSign * -0.18;
          break;
        }
      }
    }

    // Compose root matrix (world transform of animal torso origin).
    this.tempPos.set(record.x, record.y + bodyLiftY * renderScale, record.z);
    this.tempEuler.set(bodyPitch, record.heading, bodyRoll, 'YXZ');
    this.tempQuat.setFromEuler(this.tempEuler);
    this.tempScale.set(renderScale, renderScale * breathY, renderScale);
    this.tempRootMatrix.compose(this.tempPos, this.tempQuat, this.tempScale);

    // Body
    bucket.bodyMesh.setMatrixAt(slot, this.tempRootMatrix);

    // Neck & head
    this.tempPos.set(pivots.neckHead[0], pivots.neckHead[1], pivots.neckHead[2]);
    this.tempEuler.set(neckPitch, neckYaw, 0, 'YXZ');
    this.tempQuat.setFromEuler(this.tempEuler);
    this.tempScale.set(1, 1, 1);
    this.tempLocalMatrix.compose(this.tempPos, this.tempQuat, this.tempScale);
    this.tempPartMatrix.multiplyMatrices(this.tempRootMatrix, this.tempLocalMatrix);
    bucket.neckHeadMesh.setMatrixAt(slot, this.tempPartMatrix);

    // Tail
    this.tempPos.set(pivots.tail[0], pivots.tail[1], pivots.tail[2]);
    this.tempEuler.set(tailPitch, tailYaw, 0, 'YXZ');
    this.tempQuat.setFromEuler(this.tempEuler);
    this.tempLocalMatrix.compose(this.tempPos, this.tempQuat, this.tempScale);
    this.tempPartMatrix.multiplyMatrices(this.tempRootMatrix, this.tempLocalMatrix);
    bucket.tailMesh.setMatrixAt(slot, this.tempPartMatrix);

    if (!bucket.isFlying) {
      const running = record.state === 'hunt' || record.state === 'flee';
      const moving = running || record.state === 'wander';
      const stride =
        moving && speed > 0.03
          ? strideMetres(record.speciesId, bucket.species.bodyHeightM, bucket.isBiped)
          : 0;
      poseLegs(bucket.limbsAMesh, slot, record.stridePhase, stride, bucket.isBiped, true, running);
      poseLegs(bucket.limbsBMesh, slot, record.stridePhase, stride, bucket.isBiped, false, running);
    }
    // LimbsA (front pair / left leg / left wing)
    this.tempPos.set(
      pivots.limbsA[0],
      pivots.limbsA[1] - Math.max(0, bodyLiftY) * (bucket.isFlying ? 0 : 1),
      pivots.limbsA[2],
    );
    this.tempEuler.set(limbsAPitch, 0, wingLeftRoll, 'YXZ');
    this.tempQuat.setFromEuler(this.tempEuler);
    this.tempLocalMatrix.compose(this.tempPos, this.tempQuat, this.tempScale);
    this.tempPartMatrix.multiplyMatrices(this.tempRootMatrix, this.tempLocalMatrix);
    bucket.limbsAMesh.setMatrixAt(slot, this.tempPartMatrix);

    // LimbsB (rear pair / right leg / right wing)
    this.tempPos.set(
      pivots.limbsB[0],
      pivots.limbsB[1] - Math.max(0, bodyLiftY) * (bucket.isFlying ? 0 : 1),
      pivots.limbsB[2],
    );
    this.tempEuler.set(limbsBPitch, 0, wingRightRoll, 'YXZ');
    this.tempQuat.setFromEuler(this.tempEuler);
    this.tempLocalMatrix.compose(this.tempPos, this.tempQuat, this.tempScale);
    this.tempPartMatrix.multiplyMatrices(this.tempRootMatrix, this.tempLocalMatrix);
    bucket.limbsBMesh.setMatrixAt(slot, this.tempPartMatrix);

    // Individual color tint multiplier (centered near white so vertex colors stay rich).
    const baseHue = ((record.hueShift % 1) + 1) % 1;
    if (record.state === 'die') {
      const fade = 1.0 - record.decayProgress * 0.25;
      this.tempColor.setRGB(0.84 * fade, 0.8 * fade, 0.72 * fade);
    } else if (record.ageStage === 'elder') {
      this.tempColor.setHSL(baseHue, 0.08, 0.86);
    } else if (record.ageStage === 'juvenile') {
      this.tempColor.setHSL(baseHue, 0.1, 1.0);
    } else {
      this.tempColor.setHSL(baseHue, 0.11, 0.94);
    }

    bucket.bodyMesh.setColorAt(slot, this.tempColor);
    bucket.neckHeadMesh.setColorAt(slot, this.tempColor);
    bucket.tailMesh.setColorAt(slot, this.tempColor);
    bucket.limbsAMesh.setColorAt(slot, this.tempColor);
    bucket.limbsBMesh.setColorAt(slot, this.tempColor);

    bucket.visibleCount += 1;
  }

  private getOrCreateGltfInstance(
    bucket: SpeciesRenderBucket,
    slotIndex: number,
    record: FaunaRecord,
  ): GltfAnimalInstance {
    const existing = bucket.gltfInstances[slotIndex];
    if (existing && existing.animalId === record.id) {
      existing.root.visible = true;
      return existing;
    }

    if (existing) {
      existing.mixer.stopAllAction();
      existing.mixer.uncacheRoot(existing.mixer.getRoot());
      this.group.remove(existing.root);
    }

    const model = bucket.gltfModel!;
    // Apply the asset's local forward-axis correction before terrain pitch and bank.
    const root = new THREE.Group();
    const asset = cloneLoadedSpeciesScene(model);
    asset.rotateY(model.entry.rotationYOffset);
    asset.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = obj.receiveShadow = this.quality.shadowsEnabled;
      }
    });
    root.add(asset);
    const mixer = new THREE.AnimationMixer(asset);
    const actions: Partial<Record<FaunaAIState | 'idle', THREE.AnimationAction>> = {};
    const animMap = model.entry.animations;

    const clipPairs: Array<[FaunaAIState | 'idle', string]> = [
      ['idle', animMap.idle],
      ['wander', animMap.walk],
      ['graze', animMap.eat],
      ['drink', animMap.drink],
      ['hunt', animMap.run],
      ['flee', animMap.run],
      ['sleep', animMap.sleep],
      ['reproduce', animMap.idle],
      ['die', animMap.die],
    ];

    for (const [state, clipName] of clipPairs) {
      const clip =
        findAnimationClip(model.animations, clipName) ??
        findAnimationClip(model.animations, animMap.idle);
      if (clip) {
        const action = mixer.clipAction(clip);
        if (state === 'die') {
          action.setLoop(THREE.LoopOnce, 1);
          action.clampWhenFinished = true;
        }
        actions[state] = action;
      }
    }

    this.group.add(root);
    const instance: GltfAnimalInstance = {
      slotIndex,
      animalId: record.id,
      root,
      mixer,
      actions,
      activeState: null,
    };
    bucket.gltfInstances[slotIndex] = instance;
    return instance;
  }

  private updateGltfInstance(
    bucket: SpeciesRenderBucket,
    slotIndex: number,
    record: FaunaRecord,
    renderScale: number,
    simDeltaSeconds: number,
  ): void {
    const model = bucket.gltfModel!;
    const inst = this.getOrCreateGltfInstance(bucket, slotIndex, record);
    const scale = model.baseScale * renderScale;

    inst.root.position.set(record.x, record.y + model.baseYOffset * renderScale, record.z);
    inst.root.rotation.set(record.pitch, record.heading, record.bank, 'YXZ');
    inst.root.scale.setScalar(scale);

    const speed = Math.hypot(record.vx, record.vz);
    const state =
      record.state === 'wander' && speed < 0.03 && inst.actions.idle ? 'idle' : record.state;
    if (inst.activeState !== state) {
      const prevAction = inst.activeState ? inst.actions[inst.activeState] : undefined;
      const nextAction = inst.actions[state];
      if (nextAction && nextAction !== prevAction) {
        nextAction.reset().play();
        if (prevAction) nextAction.fadeIn(0.25);
        if (state !== 'die') {
          nextAction.time = ((record.animPhase / (Math.PI * 2)) % 1) * nextAction.getClip().duration;
        }
        if (prevAction) {
          prevAction.fadeOut(0.25);
        }
      }
      inst.activeState = state;
    }

    const action = inst.actions[state];
    if (action) {
      const moving = state === 'wander' || state === 'hunt' || state === 'flee';
      const sync = moving && !bucket.isFlying && action !== inst.actions.idle;
      action.timeScale = sync ? 0 : 1;
      if (sync) action.time = record.stridePhase * action.getClip().duration;
    }
    inst.mixer.update(simDeltaSeconds);
  }

  private hideGltfSlotInBucket(bucket: SpeciesRenderBucket, slotIndex: number): void {
    const inst = bucket.gltfInstances[slotIndex];
    if (inst) {
      inst.root.visible = false;
    }
  }

  private updateSelectionRing(
    record: FaunaRecord | null,
    bucket: SpeciesRenderBucket | null,
    simTimeSeconds: number,
  ): void {
    if (!record || !bucket || !record.active) {
      this.selectionRing.visible = false;
      return;
    }

    const pulse = 1.0 + Math.sin(simTimeSeconds * 3.2) * 0.06;
    const radius = Math.max(1.2, bucket.species.bodyRadiusM * 2.15) * record.scale * pulse;
    const ringY = bucket.isFlying ? record.y - 0.65 : record.y + 0.09;

    this.selectionRing.visible = true;
    this.selectionRing.position.set(record.x, ringY, record.z);
    this.selectionRing.scale.set(radius, 1, radius);
    this.selectionRingMaterial.opacity =
      record.state === 'die' ? 0.35 : 0.56 + Math.sin(simTimeSeconds * 3.2) * 0.1;
  }

  /**
   * Raycasts against active living animals' bounding spheres so clicking or
   * tapping any dinosaur or soaring pterosaur selects it cleanly.
   */
  pickAnimalAtNdc(ndcX: number, ndcY: number, camera: THREE.PerspectiveCamera): number | null {
    if (this.disposed) {
      return null;
    }

    this.tempNdc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this.tempNdc, camera);
    const ray = this.raycaster.ray;

    let closestId: number | null = null;
    let closestDistSq = Infinity;

    const pool = this.simulation.getPool();
    for (let i = 0; i < pool.length; i += 1) {
      const record = pool[i];
      if (!record.active || record.state === 'die') {
        continue;
      }

      const bucket = this.bucketBySpeciesId.get(record.speciesId);
      if (!bucket) {
        continue;
      }

      this.tempSphere.center.set(
        record.x,
        record.y + bucket.pickCenterYOffset * record.scale,
        record.z,
      );
      this.tempSphere.radius = bucket.pickRadiusBase * record.scale;

      if (!ray.intersectSphere(this.tempSphere, this.tempHitPoint)) {
        continue;
      }

      const hitDistSq = ray.origin.distanceToSquared(this.tempHitPoint);
      if (hitDistSq < closestDistSq) {
        closestDistSq = hitDistSq;
        closestId = record.id;
      }
    }

    return closestId;
  }

  /**
   * Updates rendering shadow and culling distance settings for a quality preset.
   */
  applyQuality(quality: QualityPresetConfig): void {
    this.quality = quality;
    const cast = quality.shadowsEnabled;
    const receive = quality.shadowsEnabled;

    for (const bucket of this.buckets) {
      bucket.bodyMesh.castShadow = cast;
      bucket.bodyMesh.receiveShadow = receive;
      bucket.neckHeadMesh.castShadow = cast;
      bucket.neckHeadMesh.receiveShadow = receive;
      bucket.tailMesh.castShadow = cast;
      bucket.tailMesh.receiveShadow = receive;
      bucket.limbsAMesh.castShadow = cast;
      bucket.limbsAMesh.receiveShadow = receive;
      bucket.limbsBMesh.castShadow = cast;
      bucket.limbsBMesh.receiveShadow = receive;

      for (const inst of bucket.gltfInstances) {
        if (!inst) {
          continue;
        }
        inst.root.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = cast;
            obj.receiveShadow = receive;
          }
        });
      }
    }
  }

  /**
   * Returns the total number of visible animal instances drawn in the last frame.
   */
  getVisibleCount(): number {
    return this.totalVisibleCount;
  }

  /**
   * Releases all GPU geometries, materials, animation mixers, and optional GLTF models.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.hide.dispose();

    for (const bucket of this.buckets) {
      bucket.parts.body.dispose();
      bucket.parts.neckHead.dispose();
      bucket.parts.tail.dispose();
      bucket.parts.limbsA.dispose();
      bucket.parts.limbsB.dispose();
      bucket.material.dispose();

      bucket.bodyMesh.dispose();
      bucket.neckHeadMesh.dispose();
      bucket.tailMesh.dispose();
      bucket.limbsAMesh.dispose();
      bucket.limbsBMesh.dispose();

      for (let i = 0; i < bucket.gltfInstances.length; i += 1) {
        const inst = bucket.gltfInstances[i];
        if (!inst) {
          continue;
        }
        inst.mixer.stopAllAction();
        inst.mixer.uncacheRoot(inst.mixer.getRoot());
        this.group.remove(inst.root);
        bucket.gltfInstances[i] = null;
      }

      if (bucket.gltfModel) {
        disposeLoadedSpeciesModel(bucket.gltfModel);
        bucket.gltfModel = null;
      }
    }

    this.selectionRingGeometry.dispose();
    this.selectionRingMaterial.dispose();
    this.buckets.length = 0;
    this.bucketBySpeciesId.clear();
    this.totalVisibleCount = 0;
    this.group.clear();
  }
}
