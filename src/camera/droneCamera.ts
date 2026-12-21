import * as THREE from 'three';
import type { TerrainSystem } from '../world/terrain';
import type { ExplorationInput } from './inputState';

const BASE_SPEED = 28;
const SPRINT_SPEED = 62;
const VERTICAL_SPEED = 20;
const VELOCITY_DAMPING = 8.5;
const MIN_CLEARANCE_M = 1.8;
const MAX_ALTITUDE_M = 165;
const XZ_BOUND = 244;
const MAX_PITCH_RAD = THREE.MathUtils.degToRad(82);

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Smooth, damped aerial drone camera controller for valley exploration.
 */
export class DroneCameraController {
  private terrain: TerrainSystem;
  private readonly position = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly targetVelocity = new THREE.Vector3();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly forwardVec = new THREE.Vector3();
  private readonly rightVec = new THREE.Vector3();

  private yaw = 0;
  private pitch = -0.25;

  constructor(terrain: TerrainSystem) {
    this.terrain = terrain;
    this.resetToOverview();
  }

  /**
   * Places the drone at a scenic overlook above the recommended spawn facing the lake and volcano.
   */
  public resetToOverview(): void {
    const spawn = this.terrain.getRecommendedSpawnPoint();
    const lake = this.terrain.getLakeInfo();
    const summit = this.terrain.getVolcanoSummit();

    const x = clamp(spawn.x, -XZ_BOUND, XZ_BOUND);
    const z = clamp(spawn.z, -XZ_BOUND, XZ_BOUND);
    const waterLevel = this.terrain.getEffectiveWaterLevel();
    const floorY = Math.max(this.terrain.getHeightAt(x, z), waterLevel);
    const y = clamp(Math.max(spawn.y + 28, floorY + 28), floorY + MIN_CLEARANCE_M, MAX_ALTITUDE_M);

    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);

    const lookX = lake.center.x * 0.62 + summit.x * 0.38;
    const lookZ = lake.center.y * 0.62 + summit.z * 0.38;
    const lookY = waterLevel + 10;

    const dx = lookX - x;
    const dy = lookY - y;
    const dz = lookZ - z;
    const horizDist = Math.hypot(dx, dz);

    if (horizDist > 1e-4) {
      this.yaw = Math.atan2(-dx, -dz);
      this.pitch = clamp(Math.atan2(dy, horizDist), -MAX_PITCH_RAD, MAX_PITCH_RAD);
    } else {
      this.yaw = 0;
      this.pitch = -0.28;
    }
  }

  /**
   * Adopts an external camera pose while enforcing drone bounds and terrain clearance.
   */
  public syncFromPose(position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    this.position.copy(position);
    this.euler.setFromQuaternion(quaternion, 'YXZ');
    this.yaw = this.euler.y;
    this.pitch = clamp(this.euler.x, -MAX_PITCH_RAD, MAX_PITCH_RAD);
    this.velocity.set(0, 0, 0);
    this.clampPosition();
  }

  /**
   * Updates the terrain reference (for example after a seed regeneration) and frames the new valley overview.
   */
  public setTerrain(terrain: TerrainSystem): void {
    this.terrain = terrain;
    this.resetToOverview();
  }

  /**
   * Advances damped flight physics and orientation from exploration input.
   */
  public update(dt: number, input: ExplorationInput): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);

    const look = input.consumeLookDelta();
    this.yaw += look.yaw;
    this.pitch = clamp(this.pitch + look.pitch, -MAX_PITCH_RAD, MAX_PITCH_RAD);

    const axes = input.getMoveAxes();
    const horizSpeed = axes.sprint ? SPRINT_SPEED : BASE_SPEED;

    // Derive horizontal forward and right vectors from yaw so Q/E cleanly control altitude.
    const sinYaw = Math.sin(this.yaw);
    const cosYaw = Math.cos(this.yaw);
    this.forwardVec.set(-sinYaw, 0, -cosYaw);
    this.rightVec.set(cosYaw, 0, -sinYaw);

    this.targetVelocity
      .set(0, 0, 0)
      .addScaledVector(this.forwardVec, axes.forward)
      .addScaledVector(this.rightVec, axes.right);

    const horizLen = Math.hypot(this.targetVelocity.x, this.targetVelocity.z);
    if (horizLen > 1) {
      this.targetVelocity.x /= horizLen;
      this.targetVelocity.z /= horizLen;
    }

    this.targetVelocity.x *= horizSpeed;
    this.targetVelocity.z *= horizSpeed;
    this.targetVelocity.y = axes.up * VERTICAL_SPEED;

    const blend = 1 - Math.exp(-VELOCITY_DAMPING * safeDt);
    this.velocity.lerp(this.targetVelocity, blend);
    this.position.addScaledVector(this.velocity, safeDt);

    this.clampPosition();
  }

  /**
   * Copies the current drone world position and orientation into the provided targets.
   */
  public getPose(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    outPos.copy(this.position);
    this.euler.set(this.pitch, this.yaw, 0, 'YXZ');
    outQuat.setFromEuler(this.euler);
  }

  private clampPosition(): void {
    const clampedX = clamp(this.position.x, -XZ_BOUND, XZ_BOUND);
    const clampedZ = clamp(this.position.z, -XZ_BOUND, XZ_BOUND);
    if (clampedX !== this.position.x) {
      this.position.x = clampedX;
      this.velocity.x = 0;
    }
    if (clampedZ !== this.position.z) {
      this.position.z = clampedZ;
      this.velocity.z = 0;
    }

    const minY =
      Math.max(
        this.terrain.getHeightAt(this.position.x, this.position.z),
        this.terrain.getEffectiveWaterLevel()
      ) + MIN_CLEARANCE_M;

    if (this.position.y < minY) {
      this.position.y = minY;
      if (this.velocity.y < 0) {
        this.velocity.y = 0;
      }
    } else if (this.position.y > MAX_ALTITUDE_M) {
      this.position.y = MAX_ALTITUDE_M;
      if (this.velocity.y > 0) {
        this.velocity.y = 0;
      }
    }
  }
}
