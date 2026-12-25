import * as THREE from 'three';
import type { TerrainSystem } from '../world/terrain';
import type { ExplorationInput } from './inputState';

const EYE_HEIGHT = 1.75;
const WALK_SPEED = 6.5;
const RUN_SPEED = 12.5;
const MOVE_DAMPING = 14;
const MAX_WADE_DEPTH = 0.65;
const MAX_UPHILL_SLOPE = 0.72;
const XZ_BOUND = 238;
const MAX_PITCH_RAD = THREE.MathUtils.degToRad(82);
const PLAYER_OBSTACLE_RADIUS = 0.45;
const SLIDE_DEFLECTION_ANGLES = [
  Math.PI / 6,
  -Math.PI / 6,
  Math.PI / 3,
  -Math.PI / 3,
  (Math.PI * 5) / 12,
  (-Math.PI * 5) / 12,
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Grounded first-person walking camera controller with shoreline, deep-water,
 * and steep-cliff collision handling plus subtle walking head-bob.
 */
export class FirstPersonCameraController {
  private terrain: TerrainSystem;
  private groundX = 0;
  private groundZ = 0;
  private groundY = 0;

  private readonly velocityXZ = new THREE.Vector2();
  private readonly targetVelocityXZ = new THREE.Vector2();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tempNormal = new THREE.Vector3();

  private yaw = 0;
  private pitch = -0.08;

  private bobPhase = 0;
  private bobBlend = 0;
  private obstacleQuery: ((x: number, z: number, radius: number) => boolean) | null =
    null;

  constructor(terrain: TerrainSystem) {
    this.terrain = terrain;
    this.resetToSpawn();
  }

  /**
   * Registers or clears a horizontal obstacle query (e.g., tree trunks) for walking and spawn projection.
   */
  public setObstacleQuery(
    query: ((x: number, z: number, radius: number) => boolean) | null
  ): void {
    this.obstacleQuery = query;
  }

  /**
   * Places the explorer at the terrain's recommended dry spawn point facing the lake and volcano.
   */
  public resetToSpawn(): void {
    const spawn = this.terrain.getRecommendedSpawnPoint();
    const safeSpot = this.findNearestDryWalkableSpot(spawn.x, spawn.z);

    this.groundX = safeSpot.x;
    this.groundZ = safeSpot.z;
    this.groundY = this.terrain.getHeightAt(this.groundX, this.groundZ);

    this.velocityXZ.set(0, 0);
    this.bobPhase = 0;
    this.bobBlend = 0;

    const lake = this.terrain.getLakeInfo();
    const summit = this.terrain.getVolcanoSummit();
    const lookX = lake.center.x * 0.65 + summit.x * 0.35;
    const lookZ = lake.center.y * 0.65 + summit.z * 0.35;
    const lookY = this.terrain.getEffectiveWaterLevel() + 4;

    const dx = lookX - this.groundX;
    const dy = lookY - (this.groundY + EYE_HEIGHT);
    const dz = lookZ - this.groundZ;
    const horizDist = Math.hypot(dx, dz);

    if (horizDist > 1e-4) {
      this.yaw = Math.atan2(-dx, -dz);
      this.pitch = clamp(Math.atan2(dy, horizDist), -MAX_PITCH_RAD, MAX_PITCH_RAD);
    } else {
      this.yaw = 0;
      this.pitch = -0.06;
    }
  }

  /**
   * Projects an external camera pose (e.g. from drone mode) onto the nearest dry walkable spot.
   */
  public syncFromPose(position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    this.euler.setFromQuaternion(quaternion, 'YXZ');
    this.yaw = this.euler.y;
    this.pitch = clamp(this.euler.x, -MAX_PITCH_RAD, MAX_PITCH_RAD);

    const safeSpot = this.findNearestDryWalkableSpot(position.x, position.z);
    this.groundX = safeSpot.x;
    this.groundZ = safeSpot.z;
    this.groundY = this.terrain.getHeightAt(this.groundX, this.groundZ);

    this.velocityXZ.set(0, 0);
    this.bobPhase = 0;
    this.bobBlend = 0;
  }

  /**
   * Updates the terrain reference (e.g., after seed regeneration) and relocates to the new spawn point.
   */
  public setTerrain(terrain: TerrainSystem): void {
    this.terrain = terrain;
    this.resetToSpawn();
  }

  /**
   * Advances grounded movement, water/cliff sliding, and head-bob from exploration input.
   */
  public update(dt: number, input: ExplorationInput): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);

    const look = input.consumeLookDelta();
    this.yaw += look.yaw;
    this.pitch = clamp(this.pitch + look.pitch, -MAX_PITCH_RAD, MAX_PITCH_RAD);

    const axes = input.getMoveAxes();
    const speed = axes.sprint ? RUN_SPEED : WALK_SPEED;

    const sinYaw = Math.sin(this.yaw);
    const cosYaw = Math.cos(this.yaw);
    // Horizontal forward = (-sinYaw, -cosYaw), right = (cosYaw, -sinYaw).
    const moveX = -sinYaw * axes.forward + cosYaw * axes.right;
    const moveZ = -cosYaw * axes.forward - sinYaw * axes.right;
    const moveLen = Math.hypot(moveX, moveZ);

    if (moveLen > 1e-4) {
      const invLen = moveLen > 1 ? 1 / moveLen : 1;
      this.targetVelocityXZ.set(moveX * invLen * speed, moveZ * invLen * speed);
    } else {
      this.targetVelocityXZ.set(0, 0);
    }

    const blend = 1 - Math.exp(-MOVE_DAMPING * safeDt);
    this.velocityXZ.lerp(this.targetVelocityXZ, blend);

    const prevX = this.groundX;
    const prevZ = this.groundZ;
    const stepX = this.velocityXZ.x * safeDt;
    const stepZ = this.velocityXZ.y * safeDt;

    if (Math.abs(stepX) > 1e-6 || Math.abs(stepZ) > 1e-6) {
      this.tryMoveWithSliding(stepX, stepZ);
    }

    this.groundY = this.terrain.getHeightAt(this.groundX, this.groundZ);

    // Update subtle head-bob proportional to actual ground speed.
    const actualSpeed =
      safeDt > 1e-5 ? Math.hypot(this.groundX - prevX, this.groundZ - prevZ) / safeDt : 0;
    const isMoving = actualSpeed > 0.35;
    const targetBobBlend = isMoving ? clamp(actualSpeed / RUN_SPEED + 0.35, 0, 1) : 0;
    this.bobBlend += (targetBobBlend - this.bobBlend) * (1 - Math.exp(-10 * safeDt));

    if (isMoving) {
      const cadence = axes.sprint ? 12.5 : 8.5;
      this.bobPhase = (this.bobPhase + safeDt * cadence) % (Math.PI * 4);
    } else if (this.bobBlend < 0.01) {
      this.bobBlend = 0;
    }
  }

  /**
   * Copies the grounded eye position (including subtle head-bob) and orientation into targets.
   */
  public getPose(outPos: THREE.Vector3, outQuat: THREE.Quaternion): void {
    const bobVertical = Math.sin(this.bobPhase) * 0.042 * this.bobBlend;
    const bobLateral = Math.cos(this.bobPhase * 0.5) * 0.016 * this.bobBlend;

    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    const eyeX = clamp(this.groundX + rightX * bobLateral, -XZ_BOUND, XZ_BOUND);
    const eyeZ = clamp(this.groundZ + rightZ * bobLateral, -XZ_BOUND, XZ_BOUND);
    const surfaceAtEye = this.terrain.getHeightAt(eyeX, eyeZ);
    const eyeY = Math.max(
      this.groundY + EYE_HEIGHT + bobVertical,
      surfaceAtEye + 1.5,
      this.terrain.getEffectiveWaterLevel() + 0.5
    );

    outPos.set(eyeX, eyeY, eyeZ);
    this.euler.set(this.pitch, this.yaw, 0, 'YXZ');
    outQuat.setFromEuler(this.euler);
  }

  private tryMoveWithSliding(stepX: number, stepZ: number): void {
    const curX = this.groundX;
    const curZ = this.groundZ;
    const targetX = clamp(curX + stepX, -XZ_BOUND, XZ_BOUND);
    const targetZ = clamp(curZ + stepZ, -XZ_BOUND, XZ_BOUND);

    if (this.canStep(curX, curZ, targetX, targetZ)) {
      this.groundX = targetX;
      this.groundZ = targetZ;
      return;
    }

    // Try sliding tangentially along the terrain gradient (smooth angled banks/cliffs).
    this.terrain.getNormalAt(targetX, targetZ, this.tempNormal);
    const nx = this.tempNormal.x;
    const nz = this.tempNormal.z;
    const nLenSq = nx * nx + nz * nz;
    if (nLenSq > 1e-4) {
      const invN = 1 / Math.sqrt(nLenSq);
      const unx = nx * invN;
      const unz = nz * invN;
      const dot = stepX * unx + stepZ * unz;
      const slideX = clamp(curX + (stepX - dot * unx), -XZ_BOUND, XZ_BOUND);
      const slideZ = clamp(curZ + (stepZ - dot * unz), -XZ_BOUND, XZ_BOUND);
      if (this.canStep(curX, curZ, slideX, slideZ)) {
        this.groundX = slideX;
        this.groundZ = slideZ;
        return;
      }
    }

    // Fall back to single-axis sliding (X first or Z first depending on dominant input).
    const tryXFirst = Math.abs(stepX) >= Math.abs(stepZ);
    if (tryXFirst) {
      if (Math.abs(stepX) > 1e-6 && this.canStep(curX, curZ, targetX, curZ)) {
        this.groundX = targetX;
        this.velocityXZ.y = 0;
        return;
      }
      if (Math.abs(stepZ) > 1e-6 && this.canStep(curX, curZ, curX, targetZ)) {
        this.groundZ = targetZ;
        this.velocityXZ.x = 0;
        return;
      }
    } else {
      if (Math.abs(stepZ) > 1e-6 && this.canStep(curX, curZ, curX, targetZ)) {
        this.groundZ = targetZ;
        this.velocityXZ.x = 0;
        return;
      }
      if (Math.abs(stepX) > 1e-6 && this.canStep(curX, curZ, targetX, curZ)) {
        this.groundX = targetX;
        this.velocityXZ.y = 0;
        return;
      }
    }

    // Deflected tangential sliding so walking into cylindrical tree trunks slides smoothly around them.
    if (this.obstacleQuery) {
      for (const angle of SLIDE_DEFLECTION_ANGLES) {
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const rotX = (stepX * cosA - stepZ * sinA) * cosA;
        const rotZ = (stepX * sinA + stepZ * cosA) * cosA;
        const candX = clamp(curX + rotX, -XZ_BOUND, XZ_BOUND);
        const candZ = clamp(curZ + rotZ, -XZ_BOUND, XZ_BOUND);
        if (this.canStep(curX, curZ, candX, candZ)) {
          this.groundX = candX;
          this.groundZ = candZ;
          return;
        }
      }
    }

    // All directions blocked: halt momentum against the obstacle.
    this.velocityXZ.set(0, 0);
  }

  private canStep(fromX: number, fromZ: number, toX: number, toZ: number): boolean {
    if (toX < -XZ_BOUND || toX > XZ_BOUND || toZ < -XZ_BOUND || toZ > XZ_BOUND) {
      return false;
    }

    const fromHeight = this.terrain.getHeightAt(fromX, fromZ);
    const stepDist = Math.hypot(toX - fromX, toZ - fromZ);
    if (stepDist > 0.55) {
      const midX = (fromX + toX) * 0.5;
      const midZ = (fromZ + toZ) * 0.5;
      const midSample = this.terrain.sampleAt(midX, midZ);
      if (midSample.waterDepth > MAX_WADE_DEPTH) {
        return false;
      }
      if (midSample.height > fromHeight && midSample.slope > MAX_UPHILL_SLOPE) {
        return false;
      }
      if (this.obstacleQuery?.(midX, midZ, PLAYER_OBSTACLE_RADIUS)) {
        return false;
      }
    }

    const toSample = this.terrain.sampleAt(toX, toZ);
    if (toSample.waterDepth > MAX_WADE_DEPTH) {
      return false;
    }
    if (toSample.height > fromHeight && toSample.slope > MAX_UPHILL_SLOPE) {
      return false;
    }
    if (this.obstacleQuery?.(toX, toZ, PLAYER_OBSTACLE_RADIUS)) {
      return false;
    }

    return true;
  }

  private findNearestDryWalkableSpot(startX: number, startZ: number): { x: number; z: number } {
    const cx = clamp(startX, -XZ_BOUND, XZ_BOUND);
    const cz = clamp(startZ, -XZ_BOUND, XZ_BOUND);

    if (this.isDryWalkable(cx, cz)) {
      return { x: cx, z: cz };
    }

    for (let radius = 1.5; radius <= 280; radius += 2.5) {
      const samples = Math.min(48, Math.max(12, Math.ceil((2 * Math.PI * radius) / 4)));
      for (let i = 0; i < samples; i++) {
        const angle = (i / samples) * Math.PI * 2;
        const candidateX = cx + Math.cos(angle) * radius;
        const candidateZ = cz + Math.sin(angle) * radius;
        if (
          candidateX < -XZ_BOUND ||
          candidateX > XZ_BOUND ||
          candidateZ < -XZ_BOUND ||
          candidateZ > XZ_BOUND
        ) {
          continue;
        }
        if (this.isDryWalkable(candidateX, candidateZ)) {
          return { x: candidateX, z: candidateZ };
        }
      }
    }

    const spawn = this.terrain.getRecommendedSpawnPoint();
    return {
      x: clamp(spawn.x, -XZ_BOUND, XZ_BOUND),
      z: clamp(spawn.z, -XZ_BOUND, XZ_BOUND),
    };
  }

  private isDryWalkable(x: number, z: number): boolean {
    const sample = this.terrain.sampleAt(x, z);
    if (sample.waterDepth > 0.05 || sample.slope > MAX_UPHILL_SLOPE) {
      return false;
    }
    if (this.obstacleQuery?.(x, z, PLAYER_OBSTACLE_RADIUS)) {
      return false;
    }
    return true;
  }
}
