import * as THREE from 'three';
import type { FollowTargetPose } from '../data/types';
import type { TerrainSystem } from '../world/terrain';
import type { ExplorationInput } from './inputState';

const MIN_PITCH_RAD = THREE.MathUtils.degToRad(-12);
const MAX_PITCH_RAD = THREE.MathUtils.degToRad(70);
const DEFAULT_PITCH_RAD = THREE.MathUtils.degToRad(18);
const UNDERWATER_FOLLOW_MAX_PITCH_RAD = THREE.MathUtils.degToRad(14);
const UNDERWATER_FOLLOW_DEFAULT_PITCH_RAD = THREE.MathUtils.degToRad(8);
const DEFAULT_ZOOM_RATIO = 0.16;
const ZOOM_STEP_SENSITIVITY = 0.08;
const SURFACE_CLEARANCE_M = 0.85;
const TARGET_PIVOT_HEIGHT_FACTOR = 0.55;
const PIVOT_SMOOTHING_RATE = 7.5;
const DISTANCE_SMOOTHING_RATE = 9.0;
const XZ_BOUND = 246;
const MAX_ALTITUDE_M = 175;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function getZoomBounds(bodyLengthM: number): { minDist: number; maxDist: number } {
  const safeLength = Number.isFinite(bodyLengthM) && bodyLengthM > 0 ? bodyLengthM : 6;
  const minDist = Math.max(4, safeLength * 0.9);
  const maxDist = Math.max(24, safeLength * 3.8);
  return { minDist, maxDist };
}

/**
 * Smooth orbital follow camera controller that tracks a selected fauna
 * individual while supporting drag/touch orbiting, wheel/pinch zooming,
 * and terrain/water clearance clamping.
 */
export class FollowCameraController {
  private terrain: TerrainSystem;
  private targetPose: FollowTargetPose | null = null;
  private hasActiveTarget = false;
  private trackedAnimalId: number | null = null;

  private yaw = 0;
  private pitch = DEFAULT_PITCH_RAD;
  private zoomRatio = DEFAULT_ZOOM_RATIO;
  private currentDistance = 16;

  private readonly smoothedPivot = new THREE.Vector3();
  private readonly desiredPivot = new THREE.Vector3();
  private readonly cameraPos = new THREE.Vector3(0, 18, 24);
  private readonly cameraQuat = new THREE.Quaternion();
  private readonly lookAtMatrix = new THREE.Matrix4();
  private readonly upVec = new THREE.Vector3(0, 1, 0);

  constructor(terrain: TerrainSystem) {
    this.terrain = terrain;
  }

  /**
   * Updates the terrain reference used for elevation and water-level clearance checks.
   */
  public setTerrain(terrain: TerrainSystem): void {
    this.terrain = terrain;
    if (this.hasActiveTarget) {
      this.recomputeCameraPose();
    }
  }

  /**
   * Updates the tracked fauna pose. Snaps pivot on first target assignment and
   * smoothly tracks subsequent movement or target switches.
   */
  public setTargetPose(pose: FollowTargetPose | null): void {
    this.targetPose = pose;
    if (!pose) {
      this.hasActiveTarget = false;
      this.trackedAnimalId = null;
      return;
    }

    this.desiredPivot.set(
      pose.x,
      pose.y + Math.max(0.4, pose.bodyHeightM * TARGET_PIVOT_HEIGHT_FACTOR),
      pose.z
    );

    const isNewTarget = !this.hasActiveTarget;
    const switchedAnimal = this.trackedAnimalId !== null && this.trackedAnimalId !== pose.id;
    this.hasActiveTarget = true;
    this.trackedAnimalId = pose.id;

    if (isNewTarget) {
      const { minDist, maxDist } = getZoomBounds(pose.bodyLengthM);
      this.smoothedPivot.copy(this.desiredPivot);
      this.currentDistance = minDist + (maxDist - minDist) * this.zoomRatio;
      if (pose.y < this.terrain.getEffectiveWaterLevel() - 0.25) {
        this.pitch = clamp(this.pitch, MIN_PITCH_RAD, UNDERWATER_FOLLOW_MAX_PITCH_RAD);
      }
    } else if (switchedAnimal) {
      // Gently reset distance target proportionally to the newly selected species size.
      this.zoomRatio = DEFAULT_ZOOM_RATIO;
      if (pose.y < this.terrain.getEffectiveWaterLevel() - 0.25) {
        // Level pitch when switching to a submerged creature so the camera dives underwater with it.
        this.pitch = UNDERWATER_FOLLOW_DEFAULT_PITCH_RAD;
      }
    }
  }

  /**
   * Adopts an external camera pose so switching into follow mode starts from a
   * comfortable orbit angle without whipping unexpectedly around the target.
   */
  public syncFromPose(position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    this.cameraPos.copy(position);
    this.cameraQuat.copy(quaternion);

    if (!this.targetPose) {
      return;
    }

    const pose = this.targetPose;
    this.desiredPivot.set(
      pose.x,
      pose.y + Math.max(0.4, pose.bodyHeightM * TARGET_PIVOT_HEIGHT_FACTOR),
      pose.z
    );
    this.smoothedPivot.copy(this.desiredPivot);

    const dx = position.x - this.smoothedPivot.x;
    const dy = position.y - this.smoothedPivot.y;
    const dz = position.z - this.smoothedPivot.z;
    const horizDist = Math.hypot(dx, dz);
    const totalDist = Math.hypot(horizDist, dy);

    const waterLevel = this.terrain.getEffectiveWaterLevel();
    const targetSubmerged = pose.y < waterLevel - 0.25;
    if (totalDist > 0.5) {
      this.yaw = Math.atan2(dx, dz);
      const maxSyncPitch = targetSubmerged
        ? UNDERWATER_FOLLOW_MAX_PITCH_RAD
        : MAX_PITCH_RAD;
      this.pitch = clamp(Math.atan2(dy, horizDist), MIN_PITCH_RAD, maxSyncPitch);
    } else {
      // Fallback to a flattering three-quarter rear angle based on animal heading.
      this.yaw = pose.heading + Math.PI * 0.8;
      this.pitch = targetSubmerged
        ? UNDERWATER_FOLLOW_DEFAULT_PITCH_RAD
        : DEFAULT_PITCH_RAD;
    }

    const { minDist, maxDist } = getZoomBounds(pose.bodyLengthM);
    this.zoomRatio = DEFAULT_ZOOM_RATIO;
    this.currentDistance = minDist + (maxDist - minDist) * this.zoomRatio;
    this.recomputeCameraPose();
  }

  /**
   * Advances orbit rotation, zoom distance, smoothed target tracking, and
   * terrain/water clearance clamping.
   */
  public update(dt: number, input: ExplorationInput): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    const look = input.consumeLookDelta();
    const zoomDelta = input.consumeZoomDelta();

    this.yaw += look.yaw;
    // Subtract pitch delta so dragging upward tilts the view up toward the sky.
    this.pitch = clamp(this.pitch - look.pitch, MIN_PITCH_RAD, MAX_PITCH_RAD);

    if (zoomDelta !== 0) {
      this.zoomRatio = clamp(this.zoomRatio + zoomDelta * ZOOM_STEP_SENSITIVITY, 0, 1);
    }

    if (!this.targetPose) {
      return;
    }

    const pose = this.targetPose;
    this.desiredPivot.set(
      pose.x,
      pose.y + Math.max(0.4, pose.bodyHeightM * TARGET_PIVOT_HEIGHT_FACTOR),
      pose.z
    );

    const pivotBlend = 1 - Math.exp(-PIVOT_SMOOTHING_RATE * safeDt);
    this.smoothedPivot.lerp(this.desiredPivot, pivotBlend);

    const { minDist, maxDist } = getZoomBounds(pose.bodyLengthM);
    const targetDistance = minDist + (maxDist - minDist) * this.zoomRatio;
    const distBlend = 1 - Math.exp(-DISTANCE_SMOOTHING_RATE * safeDt);
    this.currentDistance += (targetDistance - this.currentDistance) * distBlend;

    this.recomputeCameraPose();
  }

  /**
   * Copies the computed orbit camera position and orientation into the targets.
   */
  public getPose(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    outPos.copy(this.cameraPos);
    outQuat.copy(this.cameraQuat);
  }

  private recomputeCameraPose(): void {
    const cosPitch = Math.cos(this.pitch);
    const sinPitch = Math.sin(this.pitch);
    const sinYaw = Math.sin(this.yaw);
    const cosYaw = Math.cos(this.yaw);

    const camX = clamp(
      this.smoothedPivot.x + sinYaw * cosPitch * this.currentDistance,
      -XZ_BOUND,
      XZ_BOUND
    );
    const camZ = clamp(
      this.smoothedPivot.z + cosYaw * cosPitch * this.currentDistance,
      -XZ_BOUND,
      XZ_BOUND
    );
    const rawY = this.smoothedPivot.y + sinPitch * this.currentDistance;
    const groundY = this.terrain.getHeightAt(camX, camZ);
    const waterLevel = this.terrain.getEffectiveWaterLevel();
    const targetUnderwater = this.targetPose !== null && this.targetPose.y < waterLevel;
    const surfaceFloorY = targetUnderwater ? groundY : Math.max(groundY, waterLevel);
    const camY = clamp(rawY, surfaceFloorY + SURFACE_CLEARANCE_M, MAX_ALTITUDE_M);

    this.cameraPos.set(camX, camY, camZ);
    this.lookAtMatrix.lookAt(this.cameraPos, this.smoothedPivot, this.upVec);
    this.cameraQuat.setFromRotationMatrix(this.lookAtMatrix);
  }
}
