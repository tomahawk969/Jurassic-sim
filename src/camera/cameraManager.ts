import * as THREE from 'three';
import type { CameraMode, FollowTargetPose } from '../data/types';
import type { TerrainSystem } from '../world/terrain';
import { DroneCameraController } from './droneCamera';
import { FirstPersonCameraController } from './firstPersonCamera';
import { FollowCameraController } from './followCamera';
import type { ExplorationInput } from './inputState';

const CAMERA_FOV = 60;
const CAMERA_NEAR = 0.25;
const CAMERA_FAR = 950;
const MODE_TRANSITION_SECONDS = 0.75;

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Coordinates the PerspectiveCamera between aerial drone flight, grounded
 * first-person exploration, and orbital fauna follow mode with smooth cubic transitions.
 */
export class CameraManager {
  public readonly camera: THREE.PerspectiveCamera;

  private terrain: TerrainSystem;
  private readonly input: ExplorationInput;
  private readonly drone: DroneCameraController;
  private readonly firstPerson: FirstPersonCameraController;
  private readonly follow: FollowCameraController;
  private readonly modeListeners = new Set<(mode: CameraMode) => void>();

  private followTargetProvider: (() => FollowTargetPose | null) | null = null;
  private mode: CameraMode;
  private transitioning = false;
  private transitionElapsed = 0;
  private shakeEnabled = true;
  private shakeIntensity = 0;
  private shakeTime = 0;

  private readonly transitionFromPos = new THREE.Vector3();
  private readonly transitionFromQuat = new THREE.Quaternion();
  private readonly transitionToPos = new THREE.Vector3();
  private readonly transitionToQuat = new THREE.Quaternion();

  constructor(
    terrain: TerrainSystem,
    input: ExplorationInput,
    initialMode: CameraMode = 'drone'
  ) {
    this.terrain = terrain;
    this.input = input;
    this.mode = initialMode;

    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, CAMERA_NEAR, CAMERA_FAR);
    this.drone = new DroneCameraController(terrain);
    this.firstPerson = new FirstPersonCameraController(terrain);
    this.follow = new FollowCameraController(terrain);

    if (this.mode === 'drone') {
      this.drone.getPose(this.camera.position, this.camera.quaternion);
    } else if (this.mode === 'firstPerson') {
      this.firstPerson.getPose(this.camera.position, this.camera.quaternion);
    } else {
      this.follow.getPose(this.camera.position, this.camera.quaternion);
    }
    this.camera.updateMatrixWorld();
  }

  /**
   * Returns the active camera exploration mode.
   */
  public getMode(): CameraMode {
    return this.mode;
  }

  /**
   * Switches between drone, first-person, and follow modes, smoothly blending over 0.75s unless instant.
   */
  public setMode(mode: CameraMode, instant = false): void {
    if (mode === this.mode && !this.transitioning) {
      return;
    }

    const modeChanged = mode !== this.mode;
    this.mode = mode;

    // Sync the destination controller from the current camera pose before transitioning.
    if (mode === 'drone') {
      this.drone.syncFromPose(this.camera.position, this.camera.quaternion);
      this.drone.getPose(this.transitionToPos, this.transitionToQuat);
    } else if (mode === 'firstPerson') {
      this.firstPerson.syncFromPose(this.camera.position, this.camera.quaternion);
      this.firstPerson.getPose(this.transitionToPos, this.transitionToQuat);
    } else {
      const targetPose = this.followTargetProvider ? this.followTargetProvider() : null;
      this.follow.setTargetPose(targetPose);
      this.follow.syncFromPose(this.camera.position, this.camera.quaternion);
      this.follow.getPose(this.transitionToPos, this.transitionToQuat);
    }

    if (instant) {
      this.transitioning = false;
      this.transitionElapsed = 0;
      this.camera.position.copy(this.transitionToPos);
      this.camera.quaternion.copy(this.transitionToQuat);
      this.camera.updateMatrixWorld();
    } else {
      this.transitionFromPos.copy(this.camera.position);
      this.transitionFromQuat.copy(this.camera.quaternion);
      this.transitionElapsed = 0;
      this.transitioning = true;
    }

    if (modeChanged) {
      for (const listener of [...this.modeListeners]) {
        listener(this.mode);
      }
    }
  }

  /**
   * Toggles between `'drone'` and `'firstPerson'` modes (exiting `'follow'` back to `'drone'`).
   */
  public toggleMode(): CameraMode {
    const nextMode: CameraMode = this.mode === 'drone' ? 'firstPerson' : 'drone';
    this.setMode(nextMode);
    return nextMode;
  }

  /**
   * Registers or clears the callback supplying the live target pose for follow mode.
   */
  public setFollowTargetProvider(provider: (() => FollowTargetPose | null) | null): void {
    this.followTargetProvider = provider;
    const pose = provider ? provider() : null;
    this.follow.setTargetPose(pose);
  }

  /**
   * Returns true while a mode-switch transition is interpolating.
   */
  public isTransitioning(): boolean {
    return this.transitioning;
  }

  /**
   * Enables or disables procedural camera shake offsets during disasters.
   */
  public setShakeEnabled(enabled: boolean): void {
    this.shakeEnabled = enabled;
    if (!enabled) {
      this.shakeIntensity = 0;
    }
  }

  /**
   * Returns true if procedural camera shake is currently enabled.
   */
  public isShakeEnabled(): boolean {
    return this.shakeEnabled;
  }

  /**
   * Sets normalized camera shake intensity in [0, 1] without altering controller poses.
   */
  public setShakeIntensity(intensity: number): void {
    if (!Number.isFinite(intensity)) {
      this.shakeIntensity = 0;
      return;
    }
    this.shakeIntensity = Math.min(Math.max(intensity, 0), 1);
  }

  /**
   * Registers or clears an obstacle query (e.g., tree trunks) for first-person movement.
   */
  public setObstacleQuery(
    query: ((x: number, z: number, radius: number) => boolean) | null
  ): void {
    this.firstPerson.setObstacleQuery(query);
  }

  /**
   * Updates the terrain reference across controllers (e.g., after seed regeneration).
   */
  public setTerrain(terrain: TerrainSystem): void {
    this.terrain = terrain;
    this.drone.setTerrain(terrain);
    this.firstPerson.setTerrain(terrain);
    this.follow.setTerrain(terrain);

    if (this.transitioning) {
      if (this.mode === 'drone') {
        this.drone.getPose(this.transitionToPos, this.transitionToQuat);
      } else if (this.mode === 'firstPerson') {
        this.firstPerson.getPose(this.transitionToPos, this.transitionToQuat);
      } else {
        this.follow.setTargetPose(this.followTargetProvider ? this.followTargetProvider() : null);
        this.follow.getPose(this.transitionToPos, this.transitionToQuat);
      }
    } else {
      if (this.mode === 'drone') {
        this.drone.getPose(this.camera.position, this.camera.quaternion);
      } else if (this.mode === 'firstPerson') {
        this.firstPerson.getPose(this.camera.position, this.camera.quaternion);
      } else {
        this.follow.setTargetPose(this.followTargetProvider ? this.followTargetProvider() : null);
        this.follow.getPose(this.camera.position, this.camera.quaternion);
      }
      this.camera.updateMatrixWorld();
    }
  }

  /**
   * Advances active camera controller or ongoing mode transition using real elapsed frame time.
   */
  public update(realDeltaSeconds: number): void {
    const safeDt = Math.min(Math.max(realDeltaSeconds, 0), 0.1);

    if (this.transitioning) {
      // Drain accumulated look and zoom deltas so camera orientation does not jump when blend ends.
      this.input.consumeLookDelta();
      this.input.consumeZoomDelta();

      // Keep tracking moving fauna smoothly during transitions into follow mode.
      if (this.mode === 'follow') {
        const targetPose = this.followTargetProvider ? this.followTargetProvider() : null;
        this.follow.setTargetPose(targetPose);
        this.follow.update(safeDt, this.input);
        this.follow.getPose(this.transitionToPos, this.transitionToQuat);
      }

      this.transitionElapsed += safeDt;
      const t = Math.min(this.transitionElapsed / MODE_TRANSITION_SECONDS, 1);
      const eased = easeInOutCubic(t);

      this.camera.position.lerpVectors(
        this.transitionFromPos,
        this.transitionToPos,
        eased
      );

      // Keep the camera safely above terrain and water surfaces throughout the blend arc.
      const surfaceY = Math.max(
        this.terrain.getHeightAt(this.camera.position.x, this.camera.position.z),
        this.terrain.getEffectiveWaterLevel()
      );
      if (this.camera.position.y < surfaceY + 0.6) {
        this.camera.position.y = surfaceY + 0.6;
      }

      this.camera.quaternion.slerpQuaternions(
        this.transitionFromQuat,
        this.transitionToQuat,
        eased
      );

      if (t >= 1) {
        this.transitioning = false;
      }
    } else if (this.mode === 'drone') {
      this.input.consumeZoomDelta();
      this.drone.update(safeDt, this.input);
      this.drone.getPose(this.camera.position, this.camera.quaternion);
    } else if (this.mode === 'firstPerson') {
      this.input.consumeZoomDelta();
      this.firstPerson.update(safeDt, this.input);
      this.firstPerson.getPose(this.camera.position, this.camera.quaternion);
    } else {
      const targetPose = this.followTargetProvider ? this.followTargetProvider() : null;
      this.follow.setTargetPose(targetPose);
      this.follow.update(safeDt, this.input);
      this.follow.getPose(this.camera.position, this.camera.quaternion);
    }

    // Apply smooth procedural micro-offset AFTER copying controller pose so internal
    // controller state is never mutated or drifted by camera shake.
    if (this.shakeEnabled && this.shakeIntensity > 0.001) {
      this.shakeTime += safeDt;
      const t = this.shakeTime;
      const amp = this.shakeIntensity * 0.42;
      const ox = (Math.sin(t * 23.7) * 0.6 + Math.sin(t * 37.3 + 1.1) * 0.4) * amp;
      const oy = (Math.sin(t * 29.1 + 0.7) * 0.6 + Math.cos(t * 41.9) * 0.4) * amp * 0.7;
      const oz = (Math.cos(t * 21.3 + 2.3) * 0.6 + Math.sin(t * 33.7 + 0.4) * 0.4) * amp;
      this.camera.position.x += ox;
      this.camera.position.y += oy;
      this.camera.position.z += oz;

      const minSafeY =
        Math.max(
          this.terrain.getHeightAt(this.camera.position.x, this.camera.position.z),
          this.terrain.getEffectiveWaterLevel()
        ) + 0.5;
      if (this.camera.position.y < minSafeY) {
        this.camera.position.y = minSafeY;
      }
    }

    this.camera.updateMatrixWorld();
  }

  /**
   * Updates camera aspect ratio and projection matrix when viewport dimensions change.
   */
  public resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) {
      return;
    }
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Subscribes to camera mode changes and returns an unsubscribe function.
   */
  public onModeChange(cb: (mode: CameraMode) => void): () => void {
    this.modeListeners.add(cb);
    return () => {
      this.modeListeners.delete(cb);
    };
  }

  /**
   * Releases mode-change subscriptions.
   */
  public dispose(): void {
    this.modeListeners.clear();
  }
}
