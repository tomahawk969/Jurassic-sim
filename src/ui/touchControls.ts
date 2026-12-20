import type { CameraMode } from '../data/types';
import type { ExplorationInput } from '../camera/inputState';
import type { I18n } from './i18n';

const FOLLOW_PINCH_ZOOM_SCALE = 0.025;

export interface TouchControlsOptions {
  i18n: I18n;
  input: ExplorationInput;
  initialMode: CameraMode;
}

/**
 * Responsive touch exploration overlay featuring a left virtual movement
 * joystick, a right drag-to-look pad, mode-specific action buttons
 * (Up/Down for Drone mode, Run toggle for First-Person mode), and direct
 * full-canvas orbit + pinch-to-zoom gestures in Follow mode.
 */
export class TouchControls {
  private readonly i18n: I18n;
  private readonly input: ExplorationInput;
  private readonly canvas: HTMLCanvasElement;
  private readonly originalCanvasTouchAction: string;
  private readonly root: HTMLDivElement;

  private readonly leftClusterEl: HTMLDivElement;
  private readonly joystickBaseEl: HTMLDivElement;
  private readonly joystickThumbEl: HTMLDivElement;
  private readonly joystickLabelEl: HTMLSpanElement;

  private readonly rightClusterEl: HTMLDivElement;
  private readonly actionGroupEl: HTMLDivElement;
  private readonly upBtn: HTMLButtonElement;
  private readonly downBtn: HTMLButtonElement;
  private readonly runBtn: HTMLButtonElement;

  private readonly lookPadEl: HTMLDivElement;
  private readonly lookLabelEl: HTMLSpanElement;

  private readonly unsubscribeI18n: () => void;
  private readonly coarseQuery: MediaQueryList | null;

  private mode: CameraMode;
  private uiHidden = false;
  private touchCapable: boolean;
  private disposed = false;

  private movePointerId: number | null = null;
  private lookPointerId: number | null = null;
  private lastLookX = 0;
  private lastLookY = 0;
  private upPointerId: number | null = null;
  private downPointerId: number | null = null;
  private runActive = false;

  private readonly followPointers = new Map<number, { x: number; y: number }>();
  private lastFollowPinchDist: number | null = null;

  constructor(container: HTMLElement, options: TouchControlsOptions) {
    this.i18n = options.i18n;
    this.input = options.input;
    this.canvas = this.input.getCanvas();
    this.originalCanvasTouchAction = this.canvas.style.touchAction;
    this.mode = options.initialMode;
    this.touchCapable = detectTouchDevice();
    this.coarseQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: coarse)')
        : null;

    this.root = document.createElement('div');
    this.root.className = 'touch-controls';
    this.root.dataset.mode = this.mode;

    // Left virtual joystick
    this.leftClusterEl = document.createElement('div');
    this.leftClusterEl.className = 'touch-left-cluster';

    this.joystickBaseEl = document.createElement('div');
    this.joystickBaseEl.className = 'touch-joystick-base';
    this.joystickBaseEl.setAttribute('role', 'application');

    const joystickRing = document.createElement('div');
    joystickRing.className = 'touch-joystick-ring';

    this.joystickThumbEl = document.createElement('div');
    this.joystickThumbEl.className = 'touch-joystick-thumb';

    this.joystickLabelEl = document.createElement('span');
    this.joystickLabelEl.className = 'touch-pad-label';

    joystickRing.append(this.joystickThumbEl, this.joystickLabelEl);
    this.joystickBaseEl.appendChild(joystickRing);
    this.leftClusterEl.appendChild(this.joystickBaseEl);

    // Right cluster: mode action buttons + look pad
    this.rightClusterEl = document.createElement('div');
    this.rightClusterEl.className = 'touch-right-cluster';

    this.actionGroupEl = document.createElement('div');
    this.actionGroupEl.className = 'touch-action-group';

    this.upBtn = document.createElement('button');
    this.upBtn.type = 'button';
    this.upBtn.className = 'touch-action-btn';
    this.upBtn.dataset.touchAction = 'up';

    this.downBtn = document.createElement('button');
    this.downBtn.type = 'button';
    this.downBtn.className = 'touch-action-btn';
    this.downBtn.dataset.touchAction = 'down';

    this.runBtn = document.createElement('button');
    this.runBtn.type = 'button';
    this.runBtn.className = 'touch-action-btn touch-run-btn';
    this.runBtn.dataset.touchAction = 'run';
    this.runBtn.setAttribute('aria-pressed', 'false');

    this.actionGroupEl.append(this.upBtn, this.downBtn, this.runBtn);

    this.lookPadEl = document.createElement('div');
    this.lookPadEl.className = 'touch-look-pad';
    this.lookPadEl.setAttribute('role', 'application');

    this.lookLabelEl = document.createElement('span');
    this.lookLabelEl.className = 'touch-pad-label';
    this.lookPadEl.appendChild(this.lookLabelEl);

    this.rightClusterEl.append(this.actionGroupEl, this.lookPadEl);
    this.root.append(this.leftClusterEl, this.rightClusterEl);
    container.appendChild(this.root);

    this.bindEvents();
    this.unsubscribeI18n = this.i18n.onChange(() => {
      this.refreshLocaleText();
    });

    this.refreshLocaleText();
    this.syncModeButtons();
    this.syncCanvasTouchAction();
    this.syncVisibility();
  }

  setMode(mode: CameraMode): void {
    if (this.mode === mode) {
      return;
    }
    this.mode = mode;
    this.root.dataset.mode = mode;

    this.resetActivePointers();

    if (mode !== 'firstPerson' && this.runActive) {
      this.runActive = false;
      this.runBtn.setAttribute('aria-pressed', 'false');
      this.input.setTouchSprint(false);
    }

    this.syncModeButtons();
    this.syncCanvasTouchAction();
  }

  setUiHidden(hidden: boolean): void {
    this.uiHidden = hidden;
    if (hidden) {
      this.resetActivePointers();
    }
    this.syncCanvasTouchAction();
    this.syncVisibility();
  }

  isVisible(): boolean {
    return this.touchCapable && !this.uiHidden && !this.disposed;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.resetActivePointers();
    this.canvas.style.touchAction = this.originalCanvasTouchAction;
    this.input.setTouchSprint(false);
    this.unbindEvents();
    this.unsubscribeI18n();
    if (this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
  }

  private bindEvents(): void {
    this.joystickBaseEl.addEventListener('pointerdown', this.handleMoveDown);
    this.joystickBaseEl.addEventListener('pointermove', this.handleMoveMove);
    this.joystickBaseEl.addEventListener('pointerup', this.handleMoveEnd);
    this.joystickBaseEl.addEventListener('pointercancel', this.handleMoveEnd);
    this.joystickBaseEl.addEventListener('lostpointercapture', this.handleMoveEnd);

    this.lookPadEl.addEventListener('pointerdown', this.handleLookDown);
    this.lookPadEl.addEventListener('pointermove', this.handleLookMove);
    this.lookPadEl.addEventListener('pointerup', this.handleLookEnd);
    this.lookPadEl.addEventListener('pointercancel', this.handleLookEnd);
    this.lookPadEl.addEventListener('lostpointercapture', this.handleLookEnd);

    this.upBtn.addEventListener('pointerdown', this.handleUpDown);
    this.upBtn.addEventListener('pointerup', this.handleUpEnd);
    this.upBtn.addEventListener('pointercancel', this.handleUpEnd);
    this.upBtn.addEventListener('lostpointercapture', this.handleUpEnd);

    this.downBtn.addEventListener('pointerdown', this.handleDownDown);
    this.downBtn.addEventListener('pointerup', this.handleDownEnd);
    this.downBtn.addEventListener('pointercancel', this.handleDownEnd);
    this.downBtn.addEventListener('lostpointercapture', this.handleDownEnd);

    this.runBtn.addEventListener('click', this.handleRunClick);

    // Follow mode binds orbit and pinch-to-zoom directly on the canvas so
    // short single-finger taps still reach ExplorationInput.onCanvasTap.
    this.canvas.addEventListener('pointerdown', this.handleFollowPointerDown);
    window.addEventListener('pointermove', this.handleFollowPointerMove);
    window.addEventListener('pointerup', this.handleFollowPointerEnd);
    window.addEventListener('pointercancel', this.handleFollowPointerEnd);

    window.addEventListener('blur', this.handleWindowBlur);
    window.addEventListener('touchstart', this.handleFirstTouch, { passive: true });
    if (this.coarseQuery && typeof this.coarseQuery.addEventListener === 'function') {
      this.coarseQuery.addEventListener('change', this.handlePointerQueryChange);
    }
  }

  private unbindEvents(): void {
    this.joystickBaseEl.removeEventListener('pointerdown', this.handleMoveDown);
    this.joystickBaseEl.removeEventListener('pointermove', this.handleMoveMove);
    this.joystickBaseEl.removeEventListener('pointerup', this.handleMoveEnd);
    this.joystickBaseEl.removeEventListener('pointercancel', this.handleMoveEnd);
    this.joystickBaseEl.removeEventListener('lostpointercapture', this.handleMoveEnd);

    this.lookPadEl.removeEventListener('pointerdown', this.handleLookDown);
    this.lookPadEl.removeEventListener('pointermove', this.handleLookMove);
    this.lookPadEl.removeEventListener('pointerup', this.handleLookEnd);
    this.lookPadEl.removeEventListener('pointercancel', this.handleLookEnd);
    this.lookPadEl.removeEventListener('lostpointercapture', this.handleLookEnd);

    this.upBtn.removeEventListener('pointerdown', this.handleUpDown);
    this.upBtn.removeEventListener('pointerup', this.handleUpEnd);
    this.upBtn.removeEventListener('pointercancel', this.handleUpEnd);
    this.upBtn.removeEventListener('lostpointercapture', this.handleUpEnd);

    this.downBtn.removeEventListener('pointerdown', this.handleDownDown);
    this.downBtn.removeEventListener('pointerup', this.handleDownEnd);
    this.downBtn.removeEventListener('pointercancel', this.handleDownEnd);
    this.downBtn.removeEventListener('lostpointercapture', this.handleDownEnd);

    this.runBtn.removeEventListener('click', this.handleRunClick);

    this.canvas.removeEventListener('pointerdown', this.handleFollowPointerDown);
    window.removeEventListener('pointermove', this.handleFollowPointerMove);
    window.removeEventListener('pointerup', this.handleFollowPointerEnd);
    window.removeEventListener('pointercancel', this.handleFollowPointerEnd);

    window.removeEventListener('blur', this.handleWindowBlur);
    window.removeEventListener('touchstart', this.handleFirstTouch);
    if (this.coarseQuery && typeof this.coarseQuery.removeEventListener === 'function') {
      this.coarseQuery.removeEventListener('change', this.handlePointerQueryChange);
    }
  }

  private refreshLocaleText(): void {
    const moveLabel = this.i18n.t('touch.move');
    const lookLabel = this.i18n.t('touch.look');
    const upLabel = this.i18n.t('touch.up');
    const downLabel = this.i18n.t('touch.down');
    const runLabel = this.i18n.t('touch.run');

    this.joystickLabelEl.textContent = moveLabel;
    this.joystickBaseEl.setAttribute('aria-label', moveLabel);

    this.lookLabelEl.textContent = lookLabel;
    this.lookPadEl.setAttribute('aria-label', lookLabel);

    this.upBtn.textContent = upLabel;
    this.upBtn.setAttribute('aria-label', upLabel);

    this.downBtn.textContent = downLabel;
    this.downBtn.setAttribute('aria-label', downLabel);

    this.runBtn.textContent = runLabel;
    this.runBtn.setAttribute('aria-label', runLabel);
  }

  private syncModeButtons(): void {
    const isFollow = this.mode === 'follow';
    const isDrone = this.mode === 'drone';

    // Clear on-screen movement clusters in Follow mode so the viewport stays unobstructed.
    // Set explicit inline display because .touch-*-cluster uses author display: flex in CSS.
    this.leftClusterEl.hidden = isFollow;
    this.leftClusterEl.style.display = isFollow ? 'none' : '';
    this.rightClusterEl.hidden = isFollow;
    this.rightClusterEl.style.display = isFollow ? 'none' : '';

    this.upBtn.hidden = !isDrone;
    this.downBtn.hidden = !isDrone;
    this.runBtn.hidden = this.mode !== 'firstPerson';
  }

  private syncCanvasTouchAction(): void {
    if (this.mode === 'follow' && !this.uiHidden && !this.disposed) {
      this.canvas.style.touchAction = 'none';
    } else {
      this.canvas.style.touchAction = this.originalCanvasTouchAction;
    }
  }

  private syncVisibility(): void {
    this.root.hidden = !this.isVisible();
  }

  private resetActivePointers(): void {
    this.movePointerId = null;
    this.lookPointerId = null;
    this.upPointerId = null;
    this.downPointerId = null;
    this.followPointers.clear();
    this.lastFollowPinchDist = null;
    this.joystickThumbEl.style.transform = 'translate3d(0px, 0px, 0px)';
    this.upBtn.dataset.active = 'false';
    this.downBtn.dataset.active = 'false';
    this.input.setTouchMove(0, 0);
    this.input.setTouchVertical(0);
  }

  private updateJoystickFromEvent(event: PointerEvent): void {
    const rect = this.joystickBaseEl.getBoundingClientRect();
    const centerX = rect.left + rect.width * 0.5;
    const centerY = rect.top + rect.height * 0.5;
    const maxRadius = Math.max(18, rect.width * 0.36);

    let dx = event.clientX - centerX;
    let dy = event.clientY - centerY;
    const dist = Math.hypot(dx, dy);
    if (dist > maxRadius && dist > 0) {
      const scale = maxRadius / dist;
      dx *= scale;
      dy *= scale;
    }

    this.joystickThumbEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0px)`;
    const right = dx / maxRadius;
    const forward = -dy / maxRadius;
    this.input.setTouchMove(right, forward);
  }

  private syncVerticalInput(): void {
    const up = this.upPointerId !== null ? 1 : 0;
    const down = this.downPointerId !== null ? 1 : 0;
    this.input.setTouchVertical(up - down);
  }

  private readonly handleMoveDown = (event: PointerEvent): void => {
    if (this.movePointerId !== null) {
      return;
    }
    event.preventDefault();
    this.movePointerId = event.pointerId;
    safeSetPointerCapture(this.joystickBaseEl, event.pointerId);
    this.updateJoystickFromEvent(event);
  };

  private readonly handleMoveMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.movePointerId) {
      return;
    }
    event.preventDefault();
    this.updateJoystickFromEvent(event);
  };

  private readonly handleMoveEnd = (event: PointerEvent): void => {
    if (event.pointerId !== this.movePointerId) {
      return;
    }
    this.movePointerId = null;
    this.joystickThumbEl.style.transform = 'translate3d(0px, 0px, 0px)';
    this.input.setTouchMove(0, 0);
  };

  private readonly handleLookDown = (event: PointerEvent): void => {
    if (this.lookPointerId !== null) {
      return;
    }
    event.preventDefault();
    this.lookPointerId = event.pointerId;
    this.lastLookX = event.clientX;
    this.lastLookY = event.clientY;
    safeSetPointerCapture(this.lookPadEl, event.pointerId);
  };

  private readonly handleLookMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.lookPointerId) {
      return;
    }
    event.preventDefault();
    const dx = event.clientX - this.lastLookX;
    const dy = event.clientY - this.lastLookY;
    this.lastLookX = event.clientX;
    this.lastLookY = event.clientY;
    this.input.addTouchLookDelta(dx, dy);
  };

  private readonly handleLookEnd = (event: PointerEvent): void => {
    if (event.pointerId !== this.lookPointerId) {
      return;
    }
    this.lookPointerId = null;
  };

  private readonly handleUpDown = (event: PointerEvent): void => {
    if (this.mode !== 'drone' || this.upPointerId !== null) {
      return;
    }
    event.preventDefault();
    this.upPointerId = event.pointerId;
    this.upBtn.dataset.active = 'true';
    safeSetPointerCapture(this.upBtn, event.pointerId);
    this.syncVerticalInput();
  };

  private readonly handleUpEnd = (event: PointerEvent): void => {
    if (event.pointerId !== this.upPointerId) {
      return;
    }
    this.upPointerId = null;
    this.upBtn.dataset.active = 'false';
    this.syncVerticalInput();
  };

  private readonly handleDownDown = (event: PointerEvent): void => {
    if (this.mode !== 'drone' || this.downPointerId !== null) {
      return;
    }
    event.preventDefault();
    this.downPointerId = event.pointerId;
    this.downBtn.dataset.active = 'true';
    safeSetPointerCapture(this.downBtn, event.pointerId);
    this.syncVerticalInput();
  };

  private readonly handleDownEnd = (event: PointerEvent): void => {
    if (event.pointerId !== this.downPointerId) {
      return;
    }
    this.downPointerId = null;
    this.downBtn.dataset.active = 'false';
    this.syncVerticalInput();
  };

  private readonly handleRunClick = (): void => {
    if (this.mode !== 'firstPerson') {
      return;
    }
    this.runActive = !this.runActive;
    this.runBtn.setAttribute('aria-pressed', String(this.runActive));
    this.input.setTouchSprint(this.runActive);
  };

  private readonly handleFollowPointerDown = (event: PointerEvent): void => {
    if (this.mode !== 'follow' || this.uiHidden || this.disposed) {
      return;
    }
    if (event.pointerType !== 'touch') {
      return;
    }
    this.followPointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    if (this.followPointers.size === 2) {
      this.lastFollowPinchDist = this.measureFollowPinchDistance();
    } else {
      this.lastFollowPinchDist = null;
    }
  };

  private readonly handleFollowPointerMove = (event: PointerEvent): void => {
    if (this.mode !== 'follow' || this.uiHidden || this.disposed) {
      return;
    }
    if (event.pointerType !== 'touch') {
      return;
    }
    const prev = this.followPointers.get(event.pointerId);
    if (!prev) {
      return;
    }

    const dx = event.clientX - prev.x;
    const dy = event.clientY - prev.y;
    prev.x = event.clientX;
    prev.y = event.clientY;

    if (this.followPointers.size === 1) {
      this.input.addTouchLookDelta(dx, dy);
    } else if (this.followPointers.size >= 2) {
      const nextDist = this.measureFollowPinchDistance();
      if (this.lastFollowPinchDist !== null && nextDist !== null) {
        const distDelta = this.lastFollowPinchDist - nextDist;
        this.input.addTouchZoomDelta(distDelta * FOLLOW_PINCH_ZOOM_SCALE);
      }
      this.lastFollowPinchDist = nextDist;
    }
  };

  private readonly handleFollowPointerEnd = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch') {
      return;
    }
    if (!this.followPointers.delete(event.pointerId)) {
      return;
    }
    if (this.followPointers.size === 2) {
      this.lastFollowPinchDist = this.measureFollowPinchDistance();
    } else {
      this.lastFollowPinchDist = null;
    }
  };

  private measureFollowPinchDistance(): number | null {
    if (this.followPointers.size < 2) {
      return null;
    }
    const iter = this.followPointers.values();
    const a = iter.next().value;
    const b = iter.next().value;
    if (!a || !b) {
      return null;
    }
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  private readonly handleWindowBlur = (): void => {
    this.resetActivePointers();
  };

  private readonly handleFirstTouch = (): void => {
    if (!this.touchCapable) {
      this.touchCapable = true;
      this.syncVisibility();
    }
  };

  private readonly handlePointerQueryChange = (): void => {
    this.touchCapable = detectTouchDevice();
    this.syncVisibility();
  };
}

function detectTouchDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const hasCoarse =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const hasTouchPoints = (navigator.maxTouchPoints ?? 0) > 0;
  const hasTouchEvent = 'ontouchstart' in window;
  return hasCoarse || hasTouchPoints || hasTouchEvent;
}

function safeSetPointerCapture(el: HTMLElement, pointerId: number): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Ignore pointer capture errors for synthetic events.
  }
}
