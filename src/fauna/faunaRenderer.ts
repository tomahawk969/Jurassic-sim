import { strokeEffort, strokeRate } from './maneuver';
import { strideCycles } from './steering';
import { prepareNeck, poseNeck, prepareScull, poseScull, RiverPicker } from '../v6/riverMotion';
import { Closeups } from '../v6/closeups';
import { makeHide, dress } from './hide';
import { prepareLegs, poseLegs, prepareFlippers, poseFlippers } from './limbMotion';
import { FaunaFrames } from './frames';
import { damp, GaitBlend, strideMetres } from './gait';
import {wingSpan} from '../v6/flight';
import {hasDetail, immersion} from '../v6/freshwater';
import * as THREE from 'three';
import type {
  EraConfig,
  FaunaAIState,
  FaunaRecord,
  FollowTargetPose,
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
  serial: number;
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
  isAquatic: boolean;
  isSemiaquatic: boolean;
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

  // Pre-allocated per-pool-slot animation history for zero-allocation smoothing.
  private readonly frames = new FaunaFrames();
  private visualPool?: readonly FaunaRecord[];
  private readonly gaits: GaitBlend[];
  private readonly slotSerial: Int32Array;
  private readonly slotInitialized: Uint8Array;
  private readonly scanWeight: Float32Array;
  private readonly prevY: Float32Array;
  private readonly smoothedClimbRate: Float32Array;
  private readonly smoothedGlide: Float32Array;
  private readonly smoothedSwimBlend: Float32Array;

  private readonly riverPicker = new RiverPicker();
  private readonly riverSlots: Int32Array;
  private readonly strokePhase: Float32Array;
  private readonly details = new Closeups(this.group);
  private readonly inDetail: Uint8Array;
  // Packed body pitch, neck pitch/yaw and tail yaw per simulation slot.
  private readonly poseAngles: Float32Array;
  private readonly detailOrder: number[] = [];
  private previousDetailCount = 0;
  private readonly detailDistance: Float32Array;
  private readonly detailScale: Float32Array;
  private readonly hide = makeHide();
  private quality: QualityPresetConfig;
  private previousSimTime: number | null = null;
  private totalVisibleCount = 0;
  private disposed = false;

  constructor(
    simulation: Pick<FaunaSimulation, 'getPoolCapacity' | 'getPool'>,
    era: EraConfig,
    quality: QualityPresetConfig,
    private readonly studio = false,
  ) {
    this.simulation = simulation;
    this.quality = quality;
    this.capacity = Math.max(1, simulation.getPoolCapacity());
    this.riverSlots = new Int32Array(this.capacity).fill(-1);
    this.strokePhase = new Float32Array(this.capacity);
    this.inDetail = new Uint8Array(this.capacity);
    this.poseAngles = new Float32Array(this.capacity * 4).fill(NaN);
    this.detailDistance = new Float32Array(this.capacity);
    this.detailScale = new Float32Array(this.capacity);
    this.gaits = Array.from({ length: this.capacity }, () => new GaitBlend());
    this.slotSerial = new Int32Array(this.capacity);
    this.slotSerial.fill(-1);
    this.slotInitialized = new Uint8Array(this.capacity);
    this.scanWeight = new Float32Array(this.capacity);
    this.prevY = new Float32Array(this.capacity);
    this.smoothedClimbRate = new Float32Array(this.capacity);
    this.smoothedGlide = new Float32Array(this.capacity);
    this.smoothedSwimBlend = new Float32Array(this.capacity);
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
    const isFlying = species.locomotion === 'flying';
    const isAquatic = species.locomotion === 'aquatic';
    const isSemiaquatic = species.locomotion === 'semiaquatic';
    const isBiped =
      species.locomotion === 'biped' ||
      (isSemiaquatic && species.archetype === 'spinosaurus');
    const isQuadruped =
      species.locomotion === 'quadruped' ||
      (isSemiaquatic && !isBiped);

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: isAquatic ? 0.44 : isSemiaquatic ? 0.62 : isFlying ? 0.72 : 0.84,
      metalness: 0.04,
      flatShading: false,
      side: THREE.FrontSide,
    });

    dress(material, this.hide, species.bodyLengthM, isFlying || isAquatic);
    if (isAquatic) {
      prepareNeck(parts.neckHead);
      prepareFlippers(parts.limbsA);
      prepareFlippers(parts.limbsB);
    } else if (!isFlying) {
      prepareLegs(parts.limbsA, parts.pivots.limbsA[1], isQuadruped, isQuadruped);
      prepareLegs(parts.limbsB, parts.pivots.limbsB[1], isQuadruped, false);
    }
    if (isSemiaquatic) prepareScull(parts.tail, isBiped ? 0.22 : species.id === 'proganochelys' ? 0.046 : 0.18);
    const maxDim = Math.max(species.bodyLengthM, species.bodyHeightM);
    const boundingRadiusBase = isFlying
      ? Math.max(2.8, maxDim * 1.45)
      : Math.max(2.2, maxDim * 0.78);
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
      isAquatic,
      isSemiaquatic,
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

  captureStep() {
    this.frames.capture(this.simulation.getPool());
  }

  prepareFrame(alpha: number) {
    this.visualPool = this.frames.sample(this.simulation.getPool(), alpha);
  }

  followPose(pose: FollowTargetPose | null): FollowTargetPose | null {
    if (!pose) return null;
    const a = this.visualPool?.[pose.id];
    if (!a?.active || a.generation !== pose.generation) return pose;
    return { ...pose, x: a.x, y: a.y, z: a.z, heading: a.heading };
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
    waterLevel?: number,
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

    this.riverSlots.fill(-1);
    this.details.begin();
    this.detailOrder.length = 0;
    let visibleTotal = 0;
    let selectedRecord: FaunaRecord | null = null;
    let selectedBucket: SpeciesRenderBucket | null = null;

    const pool = this.visualPool ?? this.simulation.getPool();
    for (let i = 0; i < pool.length; i += 1) {
      const record = pool[i];
      // A pooled slot can be reused for a different species between two frames.
      for (const b of this.buckets) {
        if (b.gltfModel && (!record.active || b.species.id !== record.speciesId)) {
          this.hideGltfSlotInBucket(b, i);
        }
      }
      if (!record.active) {
        if (i < this.capacity) {
          this.slotInitialized[i] = 0;
          this.slotSerial[i] = -1;
        }
        continue;
      }

      this.updateSlotMotionHistory(i, record, safeDelta, waterLevel);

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
      // The studio camera uses bind coordinates. In the forest fit both
      // Rhamphorhynchus rigs to the same 2.2 m adult wingspan.
      const renderScale = record.scale * decayShrink * (bucket.isFlying && !bucket.gltfModel && !this.studio ? 2.2/wingSpan : 1);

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
      const length = bucket.species.bodyLengthM;
      const radius =
        Math.max(10, length * 4.3, Math.min(64, length * (bucket.isFlying ? 10 : 6.1))) *
        this.quality.lodDistanceMultiplier *
        (this.inDetail[i] ? 1.15 : 1);
      const detailed =
        !bucket.gltfModel &&
        hasDetail(bucket.species) &&
        // Wait for the interpolated waterline before handing swimmers to the
        // skin rig. Raw snapshots (including startup) keep the five-part pose.
        (this.studio || this.visualPool !== undefined || (!bucket.isSemiaquatic && !bucket.isAquatic)) &&
        (isSelected || this.studio || distSq < radius * radius);
      this.inDetail[i] = 0;
      if (detailed) {
        this.detailOrder.push(i);
        this.detailDistance[i] = isSelected ? -1 : distSq / (radius * radius);
        this.detailScale[i] = renderScale;
      } else {
        this.updateProceduralInstance(bucket, i, record, renderScale, simTimeSeconds, safeDelta);
      }
      visibleTotal += 1;
    }

    // Prioritize the followed individual and the largest nearby silhouettes.
    // Bound the number of skinned draw calls even inside a dense herd.
    const budget = this.quality.level === 'low' ? 3 : this.quality.level === 'medium' ? 7 : 16;
    // On low-end devices spread the first skeleton uploads across frames
    // after a camera cut. The selected animal is always first in this list.
    const available = this.quality.level === 'low'
      ? Math.min(budget, this.previousDetailCount + 2)
      : budget;
    this.previousDetailCount = Math.min(available, this.detailOrder.length);
    this.detailOrder.sort((a, b) => this.detailDistance[a] - this.detailDistance[b]);
    for (let j = 0; j < this.detailOrder.length; j++) {
      const i = this.detailOrder[j],
        record = pool[i];
      const bucket = this.bucketBySpeciesId.get(record.speciesId)!;
      if (j < available) {
        this.inDetail[i] = 1;
        this.poseAngles[4 * i] = NaN;
        this.details.draw(
          bucket.species,
          record,
          this.detailScale[i],
          safeDelta,
          this.quality.shadowsEnabled,
          this.smoothedSwimBlend[i],
        );
      } else
        this.updateProceduralInstance(
          bucket,
          i,
          record,
          this.detailScale[i],
          simTimeSeconds,
          safeDelta,
        );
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
        if (bucket.neckHeadMesh.morphTexture) bucket.neckHeadMesh.morphTexture.needsUpdate = true;
        if (bucket.tailMesh.morphTexture) bucket.tailMesh.morphTexture.needsUpdate = true;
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

  private updateSlotMotionHistory(
    slotIndex: number,
    record: FaunaRecord,
    safeDelta: number,
    waterLevel?: number,
  ): void {
    if (slotIndex < 0 || slotIndex >= this.capacity) {
      return;
    }

    const reset =
      this.slotInitialized[slotIndex] === 0 || this.slotSerial[slotIndex] !== record.mind.serial;
    if (reset) {
      this.inDetail[slotIndex] = 0;
      this.poseAngles[4 * slotIndex] = NaN;
    }

    const bucket = this.bucketBySpeciesId.get(record.speciesId);
    const swimTarget=bucket?immersion(bucket.species,(waterLevel??record.y)-record.y):0;
    const swimBlend = reset
      ? swimTarget
      : damp(this.smoothedSwimBlend[slotIndex], swimTarget, safeDelta, 5.5);
    this.smoothedSwimBlend[slotIndex] = swimBlend;

    const speed = Math.hypot(record.vx, record.vz);
    // Integrate stroke rate, so changes between cruise, burst and rest
    // never multiply an accumulated phase by a new frequency.
    if (bucket?.isAquatic || bucket?.isSemiaquatic) {
      const flow = Math.min(1, speed / Math.max(0.5, bucket.species.walkSpeedMps));
      const burst = record.state === 'hunt' || record.state === 'flee';
      const rate = bucket.isAquatic
        ? 3.36 * (0.54 + 0.46 * flow + (burst ? 0.38 : 0))
        : strokeRate(bucket.species, strokeEffort(bucket.species, speed, record.turnRate));
      this.strokePhase[slotIndex] = reset ? record.animPhase % (2 * Math.PI) :
        (this.strokePhase[slotIndex] + safeDelta * rate) % (2 * Math.PI);
    }
    const pose = groundPose(record, speed);
    const running = pose === 'flee' ||
      (pose === 'hunt' && speed >= 1.25 * (bucket?.species.walkSpeedMps ?? 1));
    const landMoveSpeed =
      bucket?.isAquatic || bucket?.isFlying
        ? 0
        : (running || pose === 'hunt' || pose === 'wander')
          ? speed * (1 - swimBlend)
          : 0;
    this.gaits[slotIndex].update(
      Math.max(landMoveSpeed, Math.abs(record.turnRate) * (1 - swimBlend) *
        (bucket?.species.walkSpeedMps ?? 1) * 0.6),
      bucket?.species.walkSpeedMps ?? 1,
      running,
      safeDelta,
      reset,
    );
    const scan = Number(record.mind.scanning > 0);
    this.scanWeight[slotIndex] = reset
      ? scan
      : damp(this.scanWeight[slotIndex], scan, safeDelta, 7);
    if (reset) {
      this.slotInitialized[slotIndex] = 1;
      this.slotSerial[slotIndex] = record.mind.serial;
      this.prevY[slotIndex] = record.y;
      this.smoothedClimbRate[slotIndex] = 0;
      this.smoothedGlide[slotIndex] = 0;
      return;
    }

    if (safeDelta > 1e-4) {
      const dt = Math.max(safeDelta, 1 / 120);
      const rawClimbRate = Math.max(-12, Math.min(12, (record.y - this.prevY[slotIndex]) / dt));
      const climbAlpha = Math.min(1, safeDelta * 5.0);
      this.smoothedClimbRate[slotIndex] +=
        (rawClimbRate - this.smoothedClimbRate[slotIndex]) * climbAlpha;
    }

    this.prevY[slotIndex] = record.y;
  }

  private updateProceduralInstance(
    bucket: SpeciesRenderBucket,
    poolIndex: number,
    record: FaunaRecord,
    renderScale: number,
    simTimeSeconds: number,
    safeDelta: number,
  ): void {
    const slot = bucket.visibleCount;
    if (slot >= this.capacity) {
      return;
    }

    const phase = record.animPhase;
    const stroke = this.strokePhase[poolIndex];
    if (bucket.isAquatic || bucket.isSemiaquatic) this.riverSlots[poolIndex] = slot;
    const pivots = bucket.parts.pivots;
    const speed = Math.hypot(record.vx, record.vz);
    const moveFactor = Math.min(1.0, speed / Math.max(0.5, bucket.species.walkSpeedMps));
    const hasHistory = poolIndex >= 0 && poolIndex < this.capacity;
    const turnRate = record.turnRate;
    const lookYaw = Math.max(-0.36, Math.min(0.36, turnRate * 0.16 + record.lookTurn * 0.2));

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
    let flipperAStroke = 0;
    let flipperBStroke = 0;
    const swimBlend = hasHistory ? this.smoothedSwimBlend[poolIndex] : bucket.isAquatic ? 1 : 0;

    if (bucket.isFlying) {
      renderScale *= wingSpan / 5.3;
      switch (record.state === 'sleep' && speed >= 0.03 ? 'wander' : record.state) {
        case 'wander':
        case 'hunt':
        case 'flee': {
          const climbRate = hasHistory ? this.smoothedClimbRate[poolIndex] : 0;
          const slowFlight = speed < bucket.species.walkSpeedMps * 0.75 ? 1.0 : 0.0;
          const climbing = Math.max(0, Math.min(1, (climbRate - 0.05) / 0.8));
          const descending = Math.max(0, Math.min(1, (-climbRate - 0.08) / 0.9));
          const cruiseWave = Math.sin(phase * 0.22 + record.id * 1.37);

          let targetGlide = 0;
          if (record.state === 'wander') {
            if (climbing > 0.35 || slowFlight > 0.5) {
              targetGlide = 0;
            } else {
              const cruiseBias = cruiseWave > -0.1 ? 1.0 : 0.2;
              targetGlide = Math.max(descending, cruiseBias * (1.0 - climbing));
            }
          } else {
            // Pursuit and evasion only glide during brisk dives.
            targetGlide = descending > 0.35 && slowFlight < 0.5 ? descending * 0.85 : 0;
          }

          let glide = targetGlide;
          if (hasHistory) {
            const glideAlpha = safeDelta > 1e-4 ? Math.min(1, safeDelta * 3.5) : 0;
            glide =
              this.smoothedGlide[poolIndex] +
              (targetGlide - this.smoothedGlide[poolIndex]) * glideAlpha;
            this.smoothedGlide[poolIndex] = glide;
          }

          const flapFreq =
            (record.state === 'flee' || record.state === 'hunt' ? 2.6 : 2.1) + climbing * 0.9;
          const flapAmp =
            (record.state === 'flee' || record.state === 'hunt' ? 0.68 : 0.52) +
            climbing * 0.2 +
            slowFlight * 0.14;
          const flapAngle = Math.sin(phase * flapFreq) * flapAmp;
          const tipTremor =
            Math.sin(simTimeSeconds * 11.5 + record.id * 2.1) * 0.025 +
            Math.sin(simTimeSeconds * 5.2 + record.id) * 0.018;
          const glideWing = 0.09 + tipTremor;
          const wingAngle = flapAngle * (1.0 - glide) + glideWing * glide;

          wingLeftRoll = -wingAngle;
          wingRightRoll = wingAngle;
          bodyLiftY += Math.sin(phase * flapFreq - 0.6) * (0.2 * (1.0 - glide) + 0.03 * glide);
          bodyPitch -= climbing * 0.08 - descending * 0.06;
          tailPitch =
            Math.sin(phase * flapFreq) * (0.08 * (1.0 - glide) + 0.02 * glide) -
            Math.max(-0.2, Math.min(0.2, climbRate * 0.08));
          neckPitch = record.state === 'hunt' ? 0.16 : 0.02 - climbing * 0.08;
          neckYaw = lookYaw;
          break;
        }
        case 'graze':
        case 'drink': {
          const swoopFlap = Math.sin(phase * 2.6) * 0.42;
          wingLeftRoll = -swoopFlap;
          wingRightRoll = swoopFlap;
          neckPitch = 0.42 + Math.sin(phase * 3.8) * 0.1;
          neckYaw = lookYaw * 0.5;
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
          neckYaw = Math.sin(phase * 1.4) * 0.22 + lookYaw;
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
    } else if (bucket.isAquatic) {
      // Smooth tandem 4-flipper underwater flight with neck/tail grace.
      if (record.state === 'die') {
        const sideSign = record.id % 2 === 0 ? 1 : -1;
        bodyRoll = sideSign * 1.15;
        bodyLiftY = 0.08;
        neckPitch = 0.22;
        tailYaw = sideSign * -0.16;
        flipperAStroke = 0;
        flipperBStroke = 0;
      } else {
        const isBurst = record.state === 'flee' || record.state === 'hunt';
        const isResting = record.state === 'sleep';
        const strokeAmp = isBurst ? 1.0 : isResting ? 0.32 : 0.62 + 0.32 * moveFactor;
        const frontPhase = stroke;
        const rearPhase = frontPhase - 1.55;

        flipperAStroke = Math.sin(frontPhase) * strokeAmp;
        flipperBStroke = Math.sin(rearPhase) * strokeAmp * 0.92;
        // Hydrofoil feathering in quadrature with up/down stroke.
        limbsAPitch = Math.cos(frontPhase) * 0.34 * strokeAmp;
        limbsBPitch = Math.cos(rearPhase) * 0.30 * strokeAmp;

        bodyLiftY = Math.sin(frontPhase - 0.55) * 0.042 * strokeAmp;
        bodyPitch += Math.cos(frontPhase) * 0.045 * strokeAmp;
        neckPitch =
          -record.pitch * 0.32 +
          (record.state === 'graze'
            ? 0.26 + Math.sin(phase * 2.6) * 0.1
            : Math.sin(frontPhase) * 0.065);
        neckYaw = lookYaw * 1.15 + Math.sin(stroke) * 0.113 * strokeAmp;
        bodyRoll += Math.sin(stroke-0.45) * 0.046 * strokeAmp;
        tailYaw = Math.sin(stroke - 0.8) * 0.16 - lookYaw * 0.52;
        tailPitch = Math.sin(rearPhase) * 0.08 * strokeAmp;
        breathY = 1.0 + Math.sin(simTimeSeconds * 1.6 + record.id) * 0.014;
      }
    } else {
      const isArmoredOrGiantHerbivore =
        bucket.species.diet === 'herbivore' &&
        (bucket.species.archetype === 'ankylosaurus' ||
          bucket.species.archetype === 'stegosaurus' ||
          bucket.species.archetype === 'triceratops' ||
          bucket.species.archetype === 'brachiosaurus' ||
          bucket.species.archetype === 'diplodocus' ||
          bucket.species.bodyLengthM >= 7.5);

      // Walk until the mouth is within reach of the water or plant.
      const pose = groundPose(record, speed);
      switch (pose) {
        case 'wander':
        case 'hunt':
        case 'flee': {
          const cycle = record.stridePhase * 2 * Math.PI;
          const sprint = this.gaits[poolIndex].run;
          const step = moveFactor * (1 + 0.3 * sprint);
          tailYaw = Math.sin(cycle - 0.6) * 0.095 * step;
          tailPitch = Math.sin(phase * 0.62) * 0.026;
          neckPitch = Math.sin(2 * cycle + 0.48) * 0.036 * step + 0.08 * sprint;
          neckYaw = Math.sin(phase * 0.53) * 0.05 + lookYaw;
          bodyLiftY =
            (0.5 - 0.5 * Math.cos(2 * cycle)) * step * bucket.parts.pivots.limbsB[1] * 0.028;

          const scan = this.scanWeight[poolIndex];
          neckPitch -= 0.21 * scan;
          neckYaw += Math.sin(simTimeSeconds * 2.5 + record.id) * 0.42 * scan;
          if (pose === 'wander' && moveFactor < 0.45) {
            // Subtle ribcage breathing while idling or wandering slowly.
            const idleBreathBlend = 1.0 - moveFactor / 0.45;
            breathY =
              1.0 + Math.sin(simTimeSeconds * 1.9 + record.id * 1.13) * 0.016 * idleBreathBlend;
          } else if (record.state === 'flee' && isArmoredOrGiantHerbivore && moveFactor < 0.35) {
            // Alert head-raised defensive stand when nearly stationary under threat.
            const standFactor = 1.0 - moveFactor / 0.35;
            neckPitch -= standFactor * 0.24;
            neckYaw += Math.sin(simTimeSeconds * 2.2 + record.id) * 0.14 * standFactor;
            bodyPitch -= standFactor * 0.04;
            breathY = 1.0 + Math.sin(simTimeSeconds * 2.6 + record.id * 1.13) * 0.02 * standFactor;
          }
          break;
        }
        case 'graze':
        case 'drink': {
          const isTallSauropod = bucket.species.archetype === 'brachiosaurus';
          const isLowHeaded =
            bucket.species.archetype === 'ankylosaurus' ||
            bucket.species.archetype === 'triceratops' ||
            bucket.species.archetype === 'postosuchus' ||
            bucket.species.archetype === 'phytosaur' ||
            bucket.species.archetype === 'proganochelys' ||
            bucket.species.archetype === 'goniopholis' ||
            bucket.species.archetype === 'deinosuchus';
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
          neckPitch = (dipTarget + chewBob) * Math.min(1, record.mind.feeding / 0.65);
          const aim =
            Math.atan2(record.targetX - record.x, record.targetZ - record.z) - record.heading;
          neckYaw =
            THREE.MathUtils.clamp(Math.atan2(Math.sin(aim), Math.cos(aim)), -0.45, 0.45) +
            Math.sin(phase * 1.2) * 0.09;
          tailYaw = Math.sin(phase * 0.7) * 0.09;
          if (record.state === 'graze') {
            breathY = 1.0 + Math.sin(simTimeSeconds * 1.7 + record.id * 1.13) * 0.018;
          }
          break;
        }
        case 'sleep': {
          const heightDrop = bucket.isSemiaquatic
            ? bucket.isBiped
              ? Math.min(bucket.species.bodyHeightM * 0.24, 1.2)
              : bucket.species.bodyHeightM * 0.14
            : bucket.species.bodyHeightM * (bucket.isQuadruped ? 0.26 : 0.36);
          bodyLiftY = -Math.min(heightDrop, 1.45);
          limbsAPitch = bucket.isSemiaquatic && !bucket.isBiped ? -0.25 : -0.85;
          limbsBPitch = bucket.isSemiaquatic && !bucket.isBiped ? 0.28 : 0.85;
          neckPitch = bucket.isSemiaquatic && !bucket.isBiped ? 0.08 : 0.32;
          neckYaw = 0.18;
          tailPitch = -0.08;
          tailYaw = 0.16;
          breathY = 1.0 + Math.sin(simTimeSeconds * 1.3 + record.id) * 0.028;
          break;
        }
        case 'reproduce': {
          neckPitch = -0.22 + Math.sin(phase * 2.6) * 0.12;
          neckYaw = Math.sin(phase * 1.8) * 0.22 + lookYaw;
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

      // Blend smoothly into sinusoidal lateral tail sculling and tucked/swept limbs while swimming.
      if (bucket.isSemiaquatic && swimBlend > 0.005 && record.state !== 'die') {
        // Use the same oscillator at all swim depths.
        const swimPhase = stroke;
        const effort = pose === 'sleep' ? 0.08 : strokeEffort(bucket.species, speed, turnRate);
        const isTurtle = bucket.species.archetype === 'proganochelys';
        const scullAmp = isTurtle ? 0.105 : bucket.isBiped ? 0.185 : 0.25;
        bodyRoll += swimBlend * effort * Math.sin(swimPhase - 0.65) * (isTurtle ? 0.046 : 0.071);
        const swimTailYaw =
          Math.sin(swimPhase) * scullAmp * effort - lookYaw * 0.42;
        const swimNeckYaw =
          -Math.sin(swimPhase - 0.45) * (isTurtle ? 0.08 : 0.12) * effort + lookYaw;
        const swimNeckPitch =
          record.state === 'graze'
            ? 0.28 + Math.sin(phase * 2.8) * 0.09
            : -record.pitch * 0.25 + Math.sin(swimPhase) * 0.03;

        let swimLimbsAPitch: number;
        let swimLimbsBPitch: number;
        if (isTurtle) {
          swimLimbsAPitch = 0.36 + Math.sin(swimPhase) * 0.42 * effort;
          swimLimbsBPitch = 0.46 - Math.sin(swimPhase - 0.47) * 0.36 * effort;
        } else if (bucket.isBiped) {
          // Spinosaurus sweeps hind legs back with alternating paddle kicks while tail sculls.
          swimLimbsAPitch = 0.48 + Math.sin(swimPhase) * 0.24 * effort;
          swimLimbsBPitch = 0.48 - Math.sin(swimPhase) * 0.24 * effort;
        } else {
          // Crocodilians & phytosaurs tuck legs sleekly backward alongside their flanks.
          swimLimbsAPitch = 0.78 + Math.sin(swimPhase) * 0.07 * effort;
          swimLimbsBPitch = 0.88 - Math.sin(swimPhase) * 0.07 * effort;
        }

        tailYaw = tailYaw + (swimTailYaw - tailYaw) * swimBlend;
        tailPitch = tailPitch + (Math.sin(swimPhase) * 0.04 - tailPitch) * swimBlend;
        neckYaw = neckYaw + (swimNeckYaw - neckYaw) * swimBlend;
        neckPitch = neckPitch + (swimNeckPitch - neckPitch) * swimBlend;
        limbsAPitch = limbsAPitch + (swimLimbsAPitch - limbsAPitch) * swimBlend;
        limbsBPitch = limbsBPitch + (swimLimbsBPitch - limbsBPitch) * swimBlend;
        bodyLiftY = bodyLiftY + (Math.sin(swimPhase) * 0.03 - bodyLiftY) * swimBlend;
      }
    }

    // Initialise from the first visible pose, including when a slot is
    // recycled or leaves the skinned pool. Paused frames keep their pose.
    if (record.state !== 'sleep' && record.state !== 'die') {
      tailYaw -= record.tailTurn * 0.21;
    }
    const offset = 4 * poolIndex, angles = this.poseAngles;
    if (Number.isFinite(angles[offset])) {
      bodyPitch = damp(angles[offset], bodyPitch, safeDelta, 11);
      neckPitch = damp(angles[offset + 1], neckPitch, safeDelta, 13);
      neckYaw = damp(angles[offset + 2], neckYaw, safeDelta, 12);
      tailYaw = damp(angles[offset + 3], tailYaw, safeDelta, bucket.isAquatic ? 22 : 15);
    }
    angles[offset] = bodyPitch;
    angles[offset + 1] = neckPitch;
    angles[offset + 2] = neckYaw;
    angles[offset + 3] = tailYaw;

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
    if (bucket.isSemiaquatic) {
      const power = record.state === 'die' || record.state === 'sleep' ? 0 : strokeEffort(bucket.species, speed, turnRate);
      poseScull(bucket.tailMesh, slot, stroke, swimBlend * power);
    }

    if (bucket.isAquatic) {
      poseNeck(bucket.neckHeadMesh,slot,flipperAStroke,flipperBStroke);
      poseFlippers(bucket.limbsAMesh, slot, flipperAStroke);
      poseFlippers(bucket.limbsBMesh, slot, flipperBStroke);
    } else if (!bucket.isFlying) {
      const gait = this.gaits[poolIndex];
      const stride = strideMetres(record.speciesId, bucket.species.bodyHeightM, bucket.isBiped);
      const forward = speed / Math.max(0.01, stride * record.scale);
      const cadence = strideCycles(forward, turnRate, bucket.isBiped, swimBlend);
      const travel = cadence > 0.025 ? stride * forward / cadence : stride;
      const spread = bucket.isBiped ? Math.abs(pivots.limbsA[0]) : stride * 0.24;
      const turnTravel = cadence > 0.025 ? spread * (1 - swimBlend) * turnRate / cadence : 0;
      poseLegs(bucket.limbsAMesh, slot, record.stridePhase, travel, bucket.isBiped, true, gait, turnTravel);
      poseLegs(bucket.limbsBMesh, slot, record.stridePhase, travel, bucket.isBiped, false, gait, turnTravel);
    }
    const liftCompensation = bucket.isFlying || bucket.isAquatic ? 0 : 1 - swimBlend;
    // LimbsA (front pair / left leg / left wing / front flipper pair)
    this.tempPos.set(
      pivots.limbsA[0],
      pivots.limbsA[1] - Math.max(0, bodyLiftY) * liftCompensation,
      pivots.limbsA[2],
    );
    this.tempEuler.set(limbsAPitch, 0, wingLeftRoll, 'YXZ');
    this.tempQuat.setFromEuler(this.tempEuler);
    this.tempLocalMatrix.compose(this.tempPos, this.tempQuat, this.tempScale);
    this.tempPartMatrix.multiplyMatrices(this.tempRootMatrix, this.tempLocalMatrix);
    bucket.limbsAMesh.setMatrixAt(slot, this.tempPartMatrix);

    // LimbsB (rear pair / right leg / right wing / rear flipper pair)
    this.tempPos.set(
      pivots.limbsB[0],
      pivots.limbsB[1] - Math.max(0, bodyLiftY) * liftCompensation,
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
    if (existing && existing.serial === record.mind.serial) {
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
      serial: record.mind.serial,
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
      record.state === 'wander' && speed < 0.03 && inst.actions.idle
        ? 'idle'
        : bucket.isFlying
          ? record.state
          : groundPose(record, speed);
    if (inst.activeState !== state) {
      const prevAction = inst.activeState ? inst.actions[inst.activeState] : undefined;
      const nextAction = inst.actions[state];
      if (nextAction && nextAction !== prevAction) {
        nextAction.reset();
        nextAction.enabled = true;
        if (state === 'die') {
          nextAction.setLoop(THREE.LoopOnce, 1);
          nextAction.clampWhenFinished = true;
        } else {
          const clipDuration = nextAction.getClip().duration;
          if (clipDuration > 0) {
            const normalized = (((record.animPhase / (Math.PI * 2)) % 1) + 1) % 1;
            nextAction.time = normalized * clipDuration;
          }
        }
        nextAction.setEffectiveTimeScale(1);
        nextAction.setEffectiveWeight(1);
        nextAction.play();
        if (prevAction) {
          prevAction.crossFadeTo(nextAction, 0.35, false);
        }
      }
      inst.activeState = state;
    }

    // Both clips follow distance travelled, even during a walk/run crossfade
    // or on the first close-up frame after switching from an instanced rig.
    if (!bucket.isFlying) {
      for (const action of [inst.actions.wander, inst.actions.hunt, inst.actions.flee]) {
        if (action && action !== inst.actions.idle) {
          action.timeScale = 0;
          action.time = record.stridePhase * action.getClip().duration;
        }
      }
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

    const pool = this.visualPool ?? this.simulation.getPool();
    for (let i = 0; i < pool.length; i += 1) {
      const record = pool[i];
      if (!record.active || record.state === 'die') {
        continue;
      }

      const bucket = this.bucketBySpeciesId.get(record.speciesId);
      if (!bucket) {
        continue;
      }

      if (bucket.isSemiaquatic || bucket.isAquatic) {
        const mesh = this.details.visibleMesh(record.id);
        if (mesh) {
          // SkinnedMesh caches the first pose's sphere. Refresh on click only
          // so a sculling tail or a raised hydrofoil remains selectable.
          mesh.updateWorldMatrix(true, true);
          mesh.computeBoundingSphere();
          const hit = this.raycaster.intersectObject(mesh, false)[0];
          if (hit && hit.distance * hit.distance < closestDistSq) {
            closestId = record.id;
            closestDistSq = hit.distance * hit.distance;
          }
          continue;
        }
      }
      const slot = this.riverSlots[i];
      if ((bucket.isSemiaquatic || bucket.isAquatic) && slot >= 0) {
        const distance = this.riverPicker.distanceSquared(ray, slot, [
          bucket.bodyMesh, bucket.neckHeadMesh, bucket.tailMesh, bucket.limbsAMesh, bucket.limbsBMesh,
        ]);
        if (distance < closestDistSq) {
          closestId = record.id;
          closestDistSq = distance;
        }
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

    this.details.dispose();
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
    this.slotSerial.fill(-1);
    this.slotInitialized.fill(0);
    this.prevY.fill(0);
    this.smoothedClimbRate.fill(0);
    this.smoothedGlide.fill(0);
    this.smoothedSwimBlend.fill(0);
    this.poseAngles.fill(NaN);
    this.buckets.length = 0;
    this.bucketBySpeciesId.clear();
    this.totalVisibleCount = 0;
    this.group.clear();
  }
}

function groundPose(record: FaunaRecord, speed: number): FaunaAIState {
  if (record.state === 'sleep' && speed >= 0.03) return 'wander';
  const seeking = record.state === 'graze' || record.state === 'drink';
  return (seeking && record.mind.feeding === 0) || (record.state === 'reproduce' && speed > 0.03)
    ? 'wander'
    : record.state;
}
