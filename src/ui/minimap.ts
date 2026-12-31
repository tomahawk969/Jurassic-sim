import type { DisasterHazard, FaunaRecord } from '../data/types';
import type { I18n } from './i18n';

/**
 * Minimap dot category used to color active fauna positions.
 */
export type MinimapDotKind = 'herbivore' | 'carnivore' | 'flyer' | 'aquatic';

/**
 * Read-only world snapshot drawn by the minimap on throttled updates.
 * `camera.yaw` follows the project / Three.js convention:
 * forward = (-sin(yaw), -cos(yaw)) in world XZ.
 */
export interface MinimapFrame {
  halfSize: number;
  lake: { x: number; z: number; radius: number };
  riverPath?: readonly { x: number; z: number; halfWidth: number }[];
  volcano: { x: number; z: number };
  hazards: readonly DisasterHazard[];
  nests?: readonly { x: number; z: number; progress: number }[];
  shelters?: readonly { x: number; z: number; kind: 'shelter' | 'den' }[];
  fauna: readonly FaunaRecord[];
  classify: (speciesId: string) => MinimapDotKind;
  camera: { x: number; z: number; yaw: number };
}

const MIN_REDRAW_INTERVAL_MS = 100;
const CANVAS_CSS_SIZE = 140;
const MAP_PAD = 6;
const LOOK_CONE_LENGTH = 20;
const LOOK_CONE_HALF_ANGLE = 0.52;
const TAU = Math.PI * 2;

const BG_COLOR = 'rgba(13, 24, 20, 0.88)';
const BOUNDS_COLOR = 'rgba(173, 214, 189, 0.38)';
const GRID_COLOR = 'rgba(173, 214, 189, 0.1)';
const LAKE_FILL = 'rgba(72, 149, 194, 0.45)';
const LAKE_STROKE = 'rgba(132, 202, 238, 0.72)';
const RIVER_FILL = 'rgba(72, 149, 194, 0.45)';
const RIVER_STROKE = 'rgba(132, 202, 238, 0.62)';
const VOLCANO_FILL = '#a83c32';
const VOLCANO_STROKE = '#ff9c7a';
const WILDFIRE_FILL = 'rgba(255, 146, 48, 0.34)';
const WILDFIRE_STROKE = '#ff9230';
const VOLCANO_HAZARD_FILL = 'rgba(235, 76, 66, 0.34)';
const VOLCANO_HAZARD_STROKE = '#eb4c42';
const METEOR_FILL = 'rgba(176, 114, 245, 0.36)';
const METEOR_STROKE = '#b072f5';
const SHELTER_FILL = '#d4c29a';
const DEN_FILL = '#d98a5f';
const SHELTER_STROKE = '#101a17';
const SHELTER_HALF_SIZE = 2.2;
const NEST_STROKE = '#f4d58d';
const NEST_RADIUS = 2.6;
const NEST_LINE_WIDTH = 1.1;
const HERBIVORE_COLOR = '#74c69d';
const CARNIVORE_COLOR = '#ff6b57';
const FLYER_COLOR = '#7cc6fe';
const AQUATIC_COLOR = '#38bdf8';
const CONE_FILL = 'rgba(242, 247, 243, 0.22)';
const CONE_STROKE = 'rgba(242, 247, 243, 0.45)';
const CAMERA_FILL = '#f2f7f3';
const CAMERA_STROKE = '#101a17';

/**
 * Compact 140x140 glassmorphic world minimap displaying terrain bounds, river
 * channel, lake, volcano marker, active disaster hazard zones, habitat
 * shelters/dens, active guarded nests, non-dying fauna dots by kind (including
 * aquatic fauna), and the camera position with its forward look cone.
 */
export class MinimapController {
  private readonly i18n: I18n;
  private readonly root: HTMLElement;
  private readonly header: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly body: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;

  private visible = true;
  private collapsed = false;
  private disposed = false;
  private lastDrawMs = -1;
  private readonly unsubscribeLocale: () => void;

  private readonly onToggleClick = (): void => {
    if (this.disposed) {
      return;
    }
    this.collapsed = !this.collapsed;
    this.syncCollapsedState();
    if (!this.collapsed) {
      this.lastDrawMs = -1;
    }
  };

  constructor(mount: HTMLElement, options: { i18n: I18n }) {
    this.i18n = options.i18n;

    this.root = document.createElement('section');
    this.root.className = 'minimap glass-panel';
    this.root.dataset.collapsed = 'false';

    this.header = document.createElement('div');
    this.header.className = 'minimap-header';

    this.titleEl = document.createElement('h3');
    this.titleEl.className = 'minimap-title';

    this.toggleBtn = document.createElement('button');
    this.toggleBtn.type = 'button';
    this.toggleBtn.className = 'hud-btn minimap-toggle';
    this.toggleBtn.setAttribute('aria-expanded', 'true');
    this.toggleBtn.addEventListener('click', this.onToggleClick);

    this.header.append(this.titleEl, this.toggleBtn);

    this.body = document.createElement('div');
    this.body.className = 'minimap-body';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'minimap-canvas';
    this.canvas.setAttribute('role', 'img');
    this.ctx = this.canvas.getContext('2d');

    this.body.append(this.canvas);
    this.root.append(this.header, this.body);
    mount.append(this.root);

    this.applyLocale();
    this.unsubscribeLocale = this.i18n.onChange(() => {
      if (this.disposed) {
        return;
      }
      this.applyLocale();
    });
  }

  update(frame: MinimapFrame, nowMs: number): void {
    if (this.disposed || !this.visible || this.collapsed) {
      return;
    }
    if (this.lastDrawMs >= 0 && nowMs >= this.lastDrawMs && nowMs - this.lastDrawMs < MIN_REDRAW_INTERVAL_MS) {
      return;
    }
    this.lastDrawMs = nowMs;
    this.draw(frame);
  }

  setVisible(v: boolean): void {
    if (this.disposed || this.visible === v) {
      return;
    }
    this.visible = v;
    this.root.hidden = !v;
    if (v) {
      this.lastDrawMs = -1;
    }
  }

  isVisible(): boolean {
    return this.visible;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribeLocale();
    this.toggleBtn.removeEventListener('click', this.onToggleClick);
    this.root.remove();
  }

  private syncCollapsedState(): void {
    this.root.dataset.collapsed = this.collapsed ? 'true' : 'false';
    this.body.hidden = this.collapsed;
    this.toggleBtn.setAttribute('aria-expanded', this.collapsed ? 'false' : 'true');
  }

  private applyLocale(): void {
    const title = this.i18n.t('minimap.title');
    this.titleEl.textContent = title;
    this.root.setAttribute('aria-label', title);

    this.toggleBtn.textContent = this.i18n.t('minimap.toggle');
    this.toggleBtn.title = this.i18n.t('minimap.toggleTooltip');
    this.toggleBtn.setAttribute('aria-label', this.i18n.t('minimap.toggleTooltip'));

    this.canvas.setAttribute('aria-label', title);
  }

  private draw(frame: MinimapFrame): void {
    const ctx = this.ctx;
    if (!ctx) {
      return;
    }

    const cssW = this.canvas.clientWidth || CANVAS_CSS_SIZE;
    const cssH = this.canvas.clientHeight || CANVAS_CSS_SIZE;
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
    const backingW = Math.round(cssW * dpr);
    const backingH = Math.round(cssH * dpr);
    if (this.canvas.width !== backingW || this.canvas.height !== backingH) {
      this.canvas.width = backingW;
      this.canvas.height = backingH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const halfSize = frame.halfSize > 0 ? frame.halfSize : 1;
    const worldSpan = halfSize * 2;
    const mapSize = Math.max(1, Math.min(cssW, cssH) - MAP_PAD * 2);
    const originX = (cssW - mapSize) * 0.5;
    const originY = (cssH - mapSize) * 0.5;
    const scale = mapSize / worldSpan;

    // Background & world bounds
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(originX, originY, mapSize, mapSize);

    // Subtle quadrant crosshairs
    const midX = originX + mapSize * 0.5;
    const midY = originY + mapSize * 0.5;
    ctx.strokeStyle = GRID_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(midX, originY);
    ctx.lineTo(midX, originY + mapSize);
    ctx.moveTo(originX, midY);
    ctx.lineTo(originX + mapSize, midY);
    ctx.stroke();

    // Meandering river channel ribbon (drawn before lake, volcano, and fauna)
    const riverPath = frame.riverPath;
    if (riverPath && riverPath.length >= 2) {
      drawRiverRibbon(ctx, riverPath, originX, originY, mapSize, halfSize, scale);
    }

    // Lake circle
    const lakeX = originX + (frame.lake.x + halfSize) * scale;
    const lakeY = originY + (frame.lake.z + halfSize) * scale;
    const lakeR = Math.max(2, frame.lake.radius * scale);
    ctx.fillStyle = LAKE_FILL;
    ctx.strokeStyle = LAKE_STROKE;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(lakeX, lakeY, lakeR, 0, TAU);
    ctx.fill();
    ctx.stroke();

    // Active disaster hazard circles (clipped inside map bounds)
    const hazards = frame.hazards;
    if (hazards.length > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(originX, originY, mapSize, mapSize);
      ctx.clip();

      for (let i = 0; i < hazards.length; i += 1) {
        const hazard = hazards[i];
        const hx = originX + (hazard.x + halfSize) * scale;
        const hy = originY + (hazard.z + halfSize) * scale;
        const hr = Math.max(3, hazard.radius * scale);

        if (hazard.type === 'wildfire') {
          ctx.fillStyle = WILDFIRE_FILL;
          ctx.strokeStyle = WILDFIRE_STROKE;
        } else if (hazard.type === 'meteor') {
          ctx.fillStyle = METEOR_FILL;
          ctx.strokeStyle = METEOR_STROKE;
        } else {
          ctx.fillStyle = VOLCANO_HAZARD_FILL;
          ctx.strokeStyle = VOLCANO_HAZARD_STROKE;
        }

        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(hx, hy, hr, 0, TAU);
        ctx.fill();
        ctx.stroke();

        if (hazard.lethalRadius > 0) {
          const lr = Math.max(1.5, hazard.lethalRadius * scale);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(hx, hy, lr, 0, TAU);
          ctx.stroke();
        }
      }

      ctx.restore();
    }

    // Volcano peak marker (triangle)
    const vx = originX + (frame.volcano.x + halfSize) * scale;
    const vy = originY + (frame.volcano.z + halfSize) * scale;
    ctx.fillStyle = VOLCANO_FILL;
    ctx.strokeStyle = VOLCANO_STROKE;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(vx, vy - 5.5);
    ctx.lineTo(vx + 5, vy + 4);
    ctx.lineTo(vx - 5, vy + 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Habitat shelters & predator dens (subtle warm-stone diamonds)
    const shelters = frame.shelters;
    if (shelters && shelters.length > 0) {
      drawShelterMarkers(ctx, shelters, originX, originY, mapSize, halfSize, scale);
    }

    // Active guarded dinosaur nests (subtle warm cream-gold hollow rings)
    const nests = frame.nests;
    if (nests && nests.length > 0) {
      drawNestMarkers(ctx, nests, originX, originY, mapSize, halfSize, scale);
    }

    // Active non-dying fauna dots batched by kind (4 zero-alloc passes)
    const fauna = frame.fauna;
    const classify = frame.classify;
    drawFaunaLayer(ctx, fauna, classify, 'herbivore', HERBIVORE_COLOR, 2.0, originX, originY, mapSize, halfSize, scale);
    drawFaunaLayer(ctx, fauna, classify, 'aquatic', AQUATIC_COLOR, 2.25, originX, originY, mapSize, halfSize, scale);
    drawFaunaLayer(ctx, fauna, classify, 'carnivore', CARNIVORE_COLOR, 2.35, originX, originY, mapSize, halfSize, scale);
    drawFaunaLayer(ctx, fauna, classify, 'flyer', FLYER_COLOR, 2.0, originX, originY, mapSize, halfSize, scale);

    // Camera dot + forward look cone: forward = (-sin(yaw), -cos(yaw)) in world XZ
    const camX = clamp(originX + (frame.camera.x + halfSize) * scale, originX, originX + mapSize);
    const camY = clamp(originY + (frame.camera.z + halfSize) * scale, originY, originY + mapSize);
    const fwdX = -Math.sin(frame.camera.yaw);
    const fwdY = -Math.cos(frame.camera.yaw);
    const angle = Math.atan2(fwdY, fwdX);

    ctx.fillStyle = CONE_FILL;
    ctx.strokeStyle = CONE_STROKE;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(camX, camY);
    ctx.arc(camX, camY, LOOK_CONE_LENGTH, angle - LOOK_CONE_HALF_ANGLE, angle + LOOK_CONE_HALF_ANGLE);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = CAMERA_FILL;
    ctx.strokeStyle = CAMERA_STROKE;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(camX, camY, 3.2, 0, TAU);
    ctx.fill();
    ctx.stroke();

    // Crisp outer border drawn last so edges stay clean
    ctx.strokeStyle = BOUNDS_COLOR;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(originX, originY, mapSize, mapSize);
  }
}

function drawRiverRibbon(
  ctx: CanvasRenderingContext2D,
  riverPath: readonly { x: number; z: number; halfWidth: number }[],
  originX: number,
  originY: number,
  mapSize: number,
  halfSize: number,
  scale: number,
): void {
  const count = riverPath.length;
  if (count < 2) {
    return;
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(originX, originY, mapSize, mapSize);
  ctx.clip();

  ctx.beginPath();

  // Forward pass along left bank using quadratic midpoint smoothing (zero allocations)
  let fallbackNx = 0;
  let fallbackNz = 1;
  let prevX = 0;
  let prevY = 0;

  for (let i = 0; i < count; i += 1) {
    const node = riverPath[i];
    const prevNode = riverPath[i > 0 ? i - 1 : 0];
    const nextNode = riverPath[i < count - 1 ? i + 1 : count - 1];
    const tx = nextNode.x - prevNode.x;
    const tz = nextNode.z - prevNode.z;
    const len = Math.hypot(tx, tz);
    if (len > 1e-6) {
      fallbackNx = -tz / len;
      fallbackNz = tx / len;
    }

    const cx = originX + (node.x + halfSize) * scale;
    const cy = originY + (node.z + halfSize) * scale;
    const hw = Math.max(1.25, (Number.isFinite(node.halfWidth) ? node.halfWidth : 0) * scale);
    const lx = cx + fallbackNx * hw;
    const ly = cy + fallbackNz * hw;

    if (i === 0) {
      ctx.moveTo(lx, ly);
      prevX = lx;
      prevY = ly;
    } else if (count === 2) {
      ctx.lineTo(lx, ly);
    } else if (i < count - 1) {
      const midX = (prevX + lx) * 0.5;
      const midY = (prevY + ly) * 0.5;
      ctx.quadraticCurveTo(prevX, prevY, midX, midY);
      prevX = lx;
      prevY = ly;
    } else {
      ctx.quadraticCurveTo(prevX, prevY, lx, ly);
    }
  }

  // Return pass along right bank (keep end normal from forward pass as fallback)
  for (let i = count - 1; i >= 0; i -= 1) {
    const node = riverPath[i];
    const prevNode = riverPath[i > 0 ? i - 1 : 0];
    const nextNode = riverPath[i < count - 1 ? i + 1 : count - 1];
    const tx = nextNode.x - prevNode.x;
    const tz = nextNode.z - prevNode.z;
    const len = Math.hypot(tx, tz);
    if (len > 1e-6) {
      fallbackNx = -tz / len;
      fallbackNz = tx / len;
    }

    const cx = originX + (node.x + halfSize) * scale;
    const cy = originY + (node.z + halfSize) * scale;
    const hw = Math.max(1.25, (Number.isFinite(node.halfWidth) ? node.halfWidth : 0) * scale);
    const rx = cx - fallbackNx * hw;
    const ry = cy - fallbackNz * hw;

    if (i === count - 1) {
      ctx.lineTo(rx, ry);
      prevX = rx;
      prevY = ry;
    } else if (count === 2) {
      ctx.lineTo(rx, ry);
    } else if (i > 0) {
      const midX = (prevX + rx) * 0.5;
      const midY = (prevY + ry) * 0.5;
      ctx.quadraticCurveTo(prevX, prevY, midX, midY);
      prevX = rx;
      prevY = ry;
    } else {
      ctx.quadraticCurveTo(prevX, prevY, rx, ry);
    }
  }

  ctx.closePath();
  ctx.fillStyle = RIVER_FILL;
  ctx.fill();
  ctx.strokeStyle = RIVER_STROKE;
  ctx.lineWidth = 0.9;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.restore();
}

function drawShelterMarkers(
  ctx: CanvasRenderingContext2D,
  shelters: readonly { x: number; z: number; kind: 'shelter' | 'den' }[],
  originX: number,
  originY: number,
  mapSize: number,
  halfSize: number,
  scale: number,
): void {
  const maxX = originX + mapSize;
  const maxY = originY + mapSize;
  const r = SHELTER_HALF_SIZE;
  ctx.strokeStyle = SHELTER_STROKE;
  ctx.lineWidth = 0.9;

  for (let i = 0; i < shelters.length; i += 1) {
    const site = shelters[i];
    if (!Number.isFinite(site.x) || !Number.isFinite(site.z)) {
      continue;
    }
    const px = clamp(originX + (site.x + halfSize) * scale, originX, maxX);
    const py = clamp(originY + (site.z + halfSize) * scale, originY, maxY);
    ctx.fillStyle = site.kind === 'den' ? DEN_FILL : SHELTER_FILL;
    ctx.beginPath();
    ctx.moveTo(px, py - r);
    ctx.lineTo(px + r, py);
    ctx.lineTo(px, py + r);
    ctx.lineTo(px - r, py);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

function drawNestMarkers(
  ctx: CanvasRenderingContext2D,
  nests: readonly { x: number; z: number; progress: number }[],
  originX: number,
  originY: number,
  mapSize: number,
  halfSize: number,
  scale: number,
): void {
  const maxX = originX + mapSize;
  const maxY = originY + mapSize;
  ctx.strokeStyle = NEST_STROKE;
  ctx.lineWidth = NEST_LINE_WIDTH;

  for (let i = 0; i < nests.length; i += 1) {
    const nest = nests[i];
    if (!Number.isFinite(nest.x) || !Number.isFinite(nest.z)) {
      continue;
    }
    const px = clamp(originX + (nest.x + halfSize) * scale, originX, maxX);
    const py = clamp(originY + (nest.z + halfSize) * scale, originY, maxY);
    ctx.beginPath();
    ctx.arc(px, py, NEST_RADIUS, 0, TAU);
    ctx.stroke();
  }
}

function drawFaunaLayer(
  ctx: CanvasRenderingContext2D,
  fauna: readonly FaunaRecord[],
  classify: (speciesId: string) => MinimapDotKind,
  targetKind: MinimapDotKind,
  color: string,
  radius: number,
  originX: number,
  originY: number,
  mapSize: number,
  halfSize: number,
  scale: number,
): void {
  const maxX = originX + mapSize;
  const maxY = originY + mapSize;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < fauna.length; i += 1) {
    const animal = fauna[i];
    if (!animal.active || animal.state === 'die') {
      continue;
    }
    if (classify(animal.speciesId) !== targetKind) {
      continue;
    }
    const px = clamp(originX + (animal.x + halfSize) * scale, originX, maxX);
    const py = clamp(originY + (animal.z + halfSize) * scale, originY, maxY);
    ctx.moveTo(px + radius, py);
    ctx.arc(px, py, radius, 0, TAU);
  }
  ctx.fill();
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
