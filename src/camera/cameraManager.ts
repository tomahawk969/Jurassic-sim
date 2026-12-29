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
  private autoOrbiting = false;
  private autoOrbitCenterX = 0;
  private autoOrbitCenterZ = 0;
  private autoOrbitRadius = 72;
  private autoOrbitHeightOffset = 28;
  private autoOrbitAngle = 0;
  private readonly autoOrbitListeners = new Set<(active: boolean) => void>();
  private readonly orbitLookEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly orbitLookMat = new THREE.Matrix4();
  private readonly orbitUp = new THREE.Vector3(0, 1, 0);
  private readonly orbitTarget = new THREE.Vector3();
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
    if (this.autoOrbiting) {
      this.stopAutoOrbit();
    }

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
   * Smoothly flies the drone camera to a specific world position looking at `lookAt`.
   */
  public flyToPose(
    position: THREE.Vector3,
    lookAt: THREE.Vector3,
    instant = false,
  ): void {
    this.stopAutoOrbit();
    const modeChanged = this.mode !== 'drone';
    this.mode = 'drone';

    const groundY = this.terrain.getHeightAt(position.x, position.z);
    const waterLevel = this.terrain.getEffectiveWaterLevel();
    const minY =
      position.y < waterLevel
        ? groundY + 1.2
        : Math.max(groundY, waterLevel) + 1.8;
    this.transitionToPos.set(
      position.x,
      Math.max(position.y, minY),
      position.z,
    );
    this.orbitLookMat.lookAt(this.transitionToPos, lookAt, this.orbitUp);
    this.transitionToQuat.setFromRotationMatrix(this.orbitLookMat);
    this.drone.syncFromPose(this.transitionToPos, this.transitionToQuat);
    this.drone.getPose(this.transitionToPos, this.transitionToQuat);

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
   * Begins a gentle cinematic aerial orbit around `(centerX, centerZ)` until cancelled by user input.
   */
  public startAutoOrbit(
    centerX: number,
    centerZ: number,
    radius = 78,
    heightOffset = 30,
  ): void {
    if (this.mode !== 'drone') {
      this.setMode('drone', true);
    }
    this.autoOrbitCenterX = centerX;
    this.autoOrbitCenterZ = centerZ;
    this.autoOrbitRadius = Math.max(24, radius);
    this.autoOrbitHeightOffset = Math.max(12, heightOffset);
    this.autoOrbitAngle = Math.atan2(
      this.camera.position.x - centerX,
      this.camera.position.z - centerZ,
    );
    this.transitioning = false;
    if (!this.autoOrbiting) {
      this.autoOrbiting = true;
      for (const listener of [...this.autoOrbitListeners]) {
        listener(true);
      }
    }
  }

  /**
   * Stops the cinematic auto-orbit and syncs drone state to the current camera pose.
   */
  public stopAutoOrbit(): void {
    if (!this.autoOrbiting) {
      return;
    }
    this.autoOrbiting = false;
    this.drone.syncFromPose(this.camera.position, this.camera.quaternion);
    for (const listener of [...this.autoOrbitListeners]) {
      listener(false);
    }
  }

  /**
   * Returns true while the gentle cinematic orbit is active.
   */
  public isAutoOrbiting(): boolean {
    return this.autoOrbiting;
  }

  /**
   * Subscribes to auto-orbit state changes and returns an unsubscribe function.
   */
  public onAutoOrbitChange(cb: (active: boolean) => void): () => void {
    this.autoOrbitListeners.add(cb);
    return () => {
      this.autoOrbitListeners.delete(cb);
    };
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

    if (this.autoOrbiting) {
      if (this.mode !== 'drone') {
        this.stopAutoOrbit();
      } else {
        const lake = terrain.getLakeInfo();
        this.drone.getPose(this.camera.position, this.camera.quaternion);
        this.autoOrbitCenterX = lake.center.x;
        this.autoOrbitCenterZ = lake.center.y;
        this.autoOrbitRadius = Math.max(58, lake.radius + 38);
        this.autoOrbitAngle = Math.atan2(
          this.camera.position.x - this.autoOrbitCenterX,
          this.camera.position.z - this.autoOrbitCenterZ,
        );
        this.transitioning = false;
        this.applyAutoOrbitPose();
        this.camera.updateMatrixWorld();
        return;
      }
    }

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
    const waterLevel = this.terrain.getEffectiveWaterLevel();
    let activeFollowTarget: FollowTargetPose | null = null;
    let wasTransitioningUnderwater = false;

    if (this.transitioning) {
      // Drain accumulated look and zoom deltas so camera orientation does not jump when blend ends.
      this.input.consumeLookDelta();
      this.input.consumeZoomDelta();

      // Keep tracking moving fauna smoothly during transitions into follow mode.
      if (this.mode === 'follow') {
        activeFollowTarget = this.followTargetProvider ? this.followTargetProvider() : null;
        this.follow.setTargetPose(activeFollowTarget);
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

      // Keep the camera safely above terrain (and above water unless diving in drone/follow mode).
      const groundY = this.terrain.getHeightAt(this.camera.position.x, this.camera.position.z);
      const allowUnderwaterTransition =
        !this.autoOrbiting &&
        (this.mode === 'drone' ||
          (this.mode === 'follow' &&
            ((activeFollowTarget !== null && activeFollowTarget.y < waterLevel) ||
              this.transitionFromPos.y < waterLevel ||
              this.transitionToPos.y < waterLevel)));
      wasTransitioningUnderwater = allowUnderwaterTransition;
      const floorY = allowUnderwaterTransition ? groundY : Math.max(groundY, waterLevel);
      if (this.camera.position.y < floorY + 0.6) {
        this.camera.position.y = floorY + 0.6;
      }

      this.camera.quaternion.slerpQuaternions(
        this.transitionFromQuat,
        this.transitionToQuat,
        eased
      );

      if (t >= 1) {
        this.transitioning = false;
      }
    } else if (this.autoOrbiting && this.mode === 'drone') {
      // Cancel pending input deltas only after checking no explicit look input arrived.
      const look = this.input.consumeLookDelta();
      const zoom = this.input.consumeZoomDelta();
      const axes = this.input.getMoveAxes();
      if (
        Math.abs(look.yaw) > 0.002 ||
        Math.abs(look.pitch) > 0.002 ||
        Math.abs(zoom) > 0.01 ||
        Math.abs(axes.forward) > 0.05 ||
        Math.abs(axes.right) > 0.05 ||
        Math.abs(axes.up) > 0.05
      ) {
        this.stopAutoOrbit();
      } else {
        this.autoOrbitAngle += safeDt * 0.065;
        this.applyAutoOrbitPose();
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
      activeFollowTarget = this.followTargetProvider ? this.followTargetProvider() : null;
      this.follow.setTargetPose(activeFollowTarget);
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

      const groundY = this.terrain.getHeightAt(this.camera.position.x, this.camera.position.z);
      const allowUnderwaterShake =
        !this.autoOrbiting &&
        (this.mode === 'drone' ||
          (this.mode === 'follow' &&
            ((activeFollowTarget !== null && activeFollowTarget.y < waterLevel) ||
              wasTransitioningUnderwater)));
      const minSafeY = (allowUnderwaterShake ? groundY : Math.max(groundY, waterLevel)) + 0.5;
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
    this.autoOrbitListeners.clear();
  }

  private applyAutoOrbitPose(): void {
    const ox =
      this.autoOrbitCenterX +
      Math.sin(this.autoOrbitAngle) * this.autoOrbitRadius;
    const oz =
      this.autoOrbitCenterZ +
      Math.cos(this.autoOrbitAngle) * this.autoOrbitRadius;
    const groundY = Math.max(
      this.terrain.getHeightAt(ox, oz),
      this.terrain.getEffectiveWaterLevel(),
    );
    const oy = Math.min(
      145,
      groundY + this.autoOrbitHeightOffset + Math.sin(this.autoOrbitAngle * 2) * 4,
    );
    this.camera.position.set(ox, oy, oz);
    const targetGroundY = Math.max(
      this.terrain.getHeightAt(this.autoOrbitCenterX, this.autoOrbitCenterZ),
      this.terrain.getEffectiveWaterLevel(),
    );
    this.orbitTarget.set(
      this.autoOrbitCenterX,
      targetGroundY + 5,
      this.autoOrbitCenterZ,
    );
    this.orbitLookMat.lookAt(this.camera.position, this.orbitTarget, this.orbitUp);
    this.orbitLookEuler.setFromRotationMatrix(this.orbitLookMat, 'YXZ');
    this.camera.quaternion.setFromEuler(this.orbitLookEuler);
  }
}
