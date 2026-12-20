const MOUSE_LOOK_SENSITIVITY = 0.0028;
const TOUCH_LOOK_SENSITIVITY = 0.0042;
const MAX_SINGLE_DELTA_PX = 220;
const WHEEL_ZOOM_SCALE = 1 / 100;
const MAX_ZOOM_DELTA = 20;
const TAP_MAX_TRAVEL_PX = 8;
const TAP_MAX_DURATION_MS = 450;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isEditableElementActive(): boolean {
  const active = document.activeElement;
  if (!active) {
    return false;
  }
  const tag = active.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return active instanceof HTMLElement && active.isContentEditable;
}

/**
 * Unified exploration input handler combining desktop keyboard, click-and-drag
 * mouse look, optional pointer-lock on double-click, and mobile touch controls.
 */
export class ExplorationInput {
  private readonly canvas: HTMLCanvasElement;
  private readonly pressedKeys = new Set<string>();

  private activeDragPointerId: number | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private isPointerLocked = false;

  private pendingYaw = 0;
  private pendingPitch = 0;
  private pendingZoom = 0;

  private readonly tapListeners = new Set<(ndcX: number, ndcY: number) => void>();
  private readonly activeCanvasTouchIds = new Set<number>();
  private tapPointerId: number | null = null;
  private tapLastX = 0;
  private tapLastY = 0;
  private tapStartTime = 0;
  private tapTravelPx = 0;

  private touchRight = 0;
  private touchForward = 0;
  private touchVertical = 0;
  private touchSprint = false;

  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    this.canvas.addEventListener('pointerdown', this.onCanvasPointerDown);
    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerUp);
    this.canvas.addEventListener('contextmenu', this.onCanvasContextMenu);
    this.canvas.addEventListener('dblclick', this.onCanvasDoubleClick);
    this.canvas.addEventListener('wheel', this.onCanvasWheel, { passive: false });

    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('pointerlockerror', this.onPointerLockError);
    document.addEventListener('mousemove', this.onDocumentMouseMove);
  }

  /**
   * Returns the underlying WebGL canvas element bound to this input handler.
   */
  public getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  /**
   * Updates virtual joystick horizontal movement axes from touch controls.
   */
  public setTouchMove(right: number, forward: number): void {
    this.touchRight = clamp(right, -1, 1);
    this.touchForward = clamp(forward, -1, 1);
  }

  /**
   * Updates vertical drone thrust axis from touch controls.
   */
  public setTouchVertical(vertical: number): void {
    this.touchVertical = clamp(vertical, -1, 1);
  }

  /**
   * Sets sprint/boost state from touch controls.
   */
  public setTouchSprint(active: boolean): void {
    this.touchSprint = active;
  }

  /**
   * Accumulates touch-drag look delta in screen pixels.
   */
  public addTouchLookDelta(deltaX: number, deltaY: number): void {
    const dx = clamp(deltaX, -MAX_SINGLE_DELTA_PX, MAX_SINGLE_DELTA_PX);
    const dy = clamp(deltaY, -MAX_SINGLE_DELTA_PX, MAX_SINGLE_DELTA_PX);
    this.pendingYaw -= dx * TOUCH_LOOK_SENSITIVITY;
    this.pendingPitch -= dy * TOUCH_LOOK_SENSITIVITY;
  }

  /**
   * Accumulates touch pinch-to-zoom delta (positive zooms out, negative zooms in).
   */
  public addTouchZoomDelta(delta: number): void {
    if (!Number.isFinite(delta) || delta === 0) {
      return;
    }
    this.pendingZoom = clamp(this.pendingZoom + clamp(delta, -4, 4), -MAX_ZOOM_DELTA, MAX_ZOOM_DELTA);
  }

  /**
   * Returns and clears accumulated zoom delta merged from mouse wheel and touch pinch.
   */
  public consumeZoomDelta(): number {
    const zoom = this.pendingZoom;
    this.pendingZoom = 0;
    return zoom;
  }

  /**
   * Subscribes to short pointer taps/clicks directly on the canvas (travel < 8px).
   * Returns an unsubscribe function.
   */
  public onCanvasTap(cb: (ndcX: number, ndcY: number) => void): () => void {
    this.tapListeners.add(cb);
    return () => {
      this.tapListeners.delete(cb);
    };
  }

  /**
   * Returns merged movement axes in [-1, 1] and sprint state across keyboard and touch.
   */
  public getMoveAxes(): {
    forward: number;
    right: number;
    up: number;
    sprint: boolean;
  } {
    let forward = 0;
    let right = 0;
    let up = 0;

    if (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp')) {
      forward += 1;
    }
    if (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown')) {
      forward -= 1;
    }
    if (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight')) {
      right += 1;
    }
    if (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft')) {
      right -= 1;
    }
    if (this.pressedKeys.has('KeyE')) {
      up += 1;
    }
    if (this.pressedKeys.has('KeyQ')) {
      up -= 1;
    }

    const keyboardSprint =
      this.pressedKeys.has('ShiftLeft') || this.pressedKeys.has('ShiftRight');

    return {
      forward: clamp(forward + this.touchForward, -1, 1),
      right: clamp(right + this.touchRight, -1, 1),
      up: clamp(up + this.touchVertical, -1, 1),
      sprint: keyboardSprint || this.touchSprint,
    };
  }

  /**
   * Returns and clears accumulated look rotation deltas (in radians).
   */
  public consumeLookDelta(): { yaw: number; pitch: number } {
    const yaw = this.pendingYaw;
    const pitch = this.pendingPitch;
    this.pendingYaw = 0;
    this.pendingPitch = 0;
    return { yaw, pitch };
  }

  /**
   * Releases all event listeners and any active pointer lock.
   */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);

    this.canvas.removeEventListener('pointerdown', this.onCanvasPointerDown);
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    window.removeEventListener('pointercancel', this.onWindowPointerUp);
    this.canvas.removeEventListener('contextmenu', this.onCanvasContextMenu);
    this.canvas.removeEventListener('dblclick', this.onCanvasDoubleClick);
    this.canvas.removeEventListener('wheel', this.onCanvasWheel);

    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('pointerlockerror', this.onPointerLockError);
    document.removeEventListener('mousemove', this.onDocumentMouseMove);

    this.tapListeners.clear();
    this.releasePointerLock();
    this.clearTransientState();
  }

  private clearTransientState(): void {
    this.pressedKeys.clear();
    this.activeDragPointerId = null;
    this.activeCanvasTouchIds.clear();
    this.tapPointerId = null;
    this.tapTravelPx = 0;
    this.pendingYaw = 0;
    this.pendingPitch = 0;
    this.pendingZoom = 0;
  }

  private releasePointerLock(): void {
    if (document.pointerLockElement === this.canvas) {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore browser errors if pointer lock was already exiting.
      }
    }
    this.isPointerLocked = false;
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.code === 'Escape' && this.isPointerLocked) {
      this.releasePointerLock();
      this.activeDragPointerId = null;
      return;
    }

    if (isEditableElementActive()) {
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    if (
      event.code === 'ArrowUp' ||
      event.code === 'ArrowDown' ||
      event.code === 'ArrowLeft' ||
      event.code === 'ArrowRight'
    ) {
      event.preventDefault();
    }

    this.pressedKeys.add(event.code);
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.code);
  };

  private readonly onWindowBlur = (): void => {
    this.releasePointerLock();
    this.clearTransientState();
  };

  private readonly onVisibilityChange = (): void => {
    if (document.hidden) {
      this.releasePointerLock();
      this.clearTransientState();
    }
  };

  private readonly onCanvasPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      this.activeCanvasTouchIds.add(event.pointerId);
      if (this.activeCanvasTouchIds.size === 1 && !this.isPointerLocked) {
        this.beginTapCandidate(event);
      } else {
        // Multi-touch gesture (e.g. pinch zoom) cancels tap selection.
        this.tapPointerId = null;
      }
      // Touch look is handled via TouchControls -> addTouchLookDelta.
      return;
    }
    if (this.isPointerLocked) {
      return;
    }
    // Allow left (0) or right (2) button drag without context menu interruption.
    if (event.button !== 0 && event.button !== 2) {
      return;
    }
    if (event.button === 0) {
      this.beginTapCandidate(event);
    }
    this.activeDragPointerId = event.pointerId;
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
  };

  private beginTapCandidate(event: PointerEvent): void {
    this.tapPointerId = event.pointerId;
    this.tapLastX = event.clientX;
    this.tapLastY = event.clientY;
    this.tapStartTime = performance.now();
    this.tapTravelPx = 0;
  }

  private readonly onWindowPointerMove = (event: PointerEvent): void => {
    if (event.pointerId === this.tapPointerId) {
      this.tapTravelPx += Math.hypot(
        event.clientX - this.tapLastX,
        event.clientY - this.tapLastY
      );
      this.tapLastX = event.clientX;
      this.tapLastY = event.clientY;
      if (this.tapTravelPx >= TAP_MAX_TRAVEL_PX) {
        this.tapPointerId = null;
      }
    }

    if (this.isPointerLocked) {
      return;
    }
    if (this.activeDragPointerId === null || event.pointerId !== this.activeDragPointerId) {
      return;
    }
    if (event.buttons === 0) {
      this.activeDragPointerId = null;
      return;
    }

    const dx = clamp(
      event.clientX - this.lastPointerX,
      -MAX_SINGLE_DELTA_PX,
      MAX_SINGLE_DELTA_PX
    );
    const dy = clamp(
      event.clientY - this.lastPointerY,
      -MAX_SINGLE_DELTA_PX,
      MAX_SINGLE_DELTA_PX
    );
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;

    this.pendingYaw -= dx * MOUSE_LOOK_SENSITIVITY;
    this.pendingPitch -= dy * MOUSE_LOOK_SENSITIVITY;
  };

  private readonly onWindowPointerUp = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      this.activeCanvasTouchIds.delete(event.pointerId);
    }

    if (event.pointerId === this.activeDragPointerId) {
      this.activeDragPointerId = null;
    }

    if (event.pointerId === this.tapPointerId) {
      const totalTravel =
        this.tapTravelPx +
        Math.hypot(event.clientX - this.tapLastX, event.clientY - this.tapLastY);
      const elapsedMs = performance.now() - this.tapStartTime;
      this.tapPointerId = null;

      if (
        event.type === 'pointerup' &&
        !this.disposed &&
        !this.isPointerLocked &&
        totalTravel < TAP_MAX_TRAVEL_PX &&
        elapsedMs <= TAP_MAX_DURATION_MS &&
        this.tapListeners.size > 0
      ) {
        const rect = this.canvas.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const ndcX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
          const ndcY = -((event.clientY - rect.top) / rect.height) * 2 + 1;
          for (const listener of [...this.tapListeners]) {
            listener(ndcX, ndcY);
          }
        }
      }
    }
  };

  private readonly onCanvasWheel = (event: WheelEvent): void => {
    if (this.disposed || isEditableElementActive()) {
      return;
    }
    let scale = 1;
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
      scale = 16;
    } else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
      scale = 100;
    }
    const normalizedDelta = clamp(event.deltaY * scale * WHEEL_ZOOM_SCALE, -4, 4);
    if (normalizedDelta !== 0) {
      this.pendingZoom = clamp(
        this.pendingZoom + normalizedDelta,
        -MAX_ZOOM_DELTA,
        MAX_ZOOM_DELTA
      );
    }
    event.preventDefault();
  };

  private readonly onCanvasContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  private readonly onCanvasDoubleClick = (): void => {
    if (this.disposed || document.pointerLockElement === this.canvas) {
      return;
    }
    const requestLock = this.canvas.requestPointerLock as
      | (() => Promise<void> | void)
      | undefined;
    if (!requestLock) {
      return;
    }
    try {
      const maybePromise = requestLock.call(this.canvas);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {
          // Pointer lock rejection (e.g. user/iframe policy) is non-fatal; click-drag remains active.
        });
      }
    } catch {
      // Ignore unsupported or disallowed pointer lock attempts.
    }
  };

  private readonly onPointerLockChange = (): void => {
    this.isPointerLocked = document.pointerLockElement === this.canvas;
    this.activeDragPointerId = null;
  };

  private readonly onPointerLockError = (): void => {
    this.isPointerLocked = false;
  };

  private readonly onDocumentMouseMove = (event: MouseEvent): void => {
    if (!this.isPointerLocked) {
      return;
    }
    const dx = clamp(event.movementX, -MAX_SINGLE_DELTA_PX, MAX_SINGLE_DELTA_PX);
    const dy = clamp(event.movementY, -MAX_SINGLE_DELTA_PX, MAX_SINGLE_DELTA_PX);
    this.pendingYaw -= dx * MOUSE_LOOK_SENSITIVITY;
    this.pendingPitch -= dy * MOUSE_LOOK_SENSITIVITY;
  };
}
