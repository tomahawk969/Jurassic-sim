import type { I18n } from './i18n';

/**
 * Snapshot of active ecosystem counts appended to the sparkline ring buffer.
 */
export interface EcosystemSample {
  flora: number;
  herbivores: number;
  carnivores: number;
}

const BUFFER_CAPACITY = 60;
const FLORA_COLOR = '#74c69d';
const HERBIVORE_COLOR = '#f2b85c';
const CARNIVORE_COLOR = '#ef7f67';
const GRID_COLOR = 'rgba(173, 214, 189, 0.16)';
const BASELINE_COLOR = 'rgba(173, 214, 189, 0.28)';
const PAD_X = 4;
const PAD_Y = 5;

/**
 * Compact glassmorphic sparkline widget tracking flora, herbivore, and carnivore
 * counts in a fixed 60-sample Float32Array ring buffer. Each series auto-scales
 * independently so small carnivore counts remain legible alongside flora.
 */
export class EcosystemGraphController {
  private readonly i18n: I18n;
  private readonly root: HTMLElement;
  private readonly header: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly body: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly legendEl: HTMLElement;
  private readonly floraLabelEl: HTMLElement;
  private readonly herbLabelEl: HTMLElement;
  private readonly carnLabelEl: HTMLElement;
  private readonly floraValueEl: HTMLElement;
  private readonly herbValueEl: HTMLElement;
  private readonly carnValueEl: HTMLElement;

  private readonly floraBuf = new Float32Array(BUFFER_CAPACITY);
  private readonly herbBuf = new Float32Array(BUFFER_CAPACITY);
  private readonly carnBuf = new Float32Array(BUFFER_CAPACITY);
  private writeIndex = 0;
  private sampleCount = 0;
  private lastFlora = Number.NaN;
  private lastHerb = Number.NaN;
  private lastCarn = Number.NaN;

  private visible = true;
  private collapsed = false;
  private disposed = false;
  private readonly unsubscribeLocale: () => void;

  private readonly onToggleClick = (): void => {
    if (this.disposed) {
      return;
    }
    this.collapsed = !this.collapsed;
    this.syncCollapsedState();
    if (this.visible && !this.collapsed) {
      this.redraw();
    }
  };

  constructor(mount: HTMLElement, options: { i18n: I18n }) {
    this.i18n = options.i18n;

    this.root = document.createElement('section');
    this.root.className = 'eco-graph glass-panel';
    this.root.dataset.collapsed = 'false';

    this.header = document.createElement('div');
    this.header.className = 'eco-graph-header';

    this.titleEl = document.createElement('h3');
    this.titleEl.className = 'eco-graph-title';

    this.toggleBtn = document.createElement('button');
    this.toggleBtn.type = 'button';
    this.toggleBtn.className = 'hud-btn eco-graph-toggle';
    this.toggleBtn.setAttribute('aria-expanded', 'true');
    this.toggleBtn.addEventListener('click', this.onToggleClick);

    this.header.append(this.titleEl, this.toggleBtn);

    this.body = document.createElement('div');
    this.body.className = 'eco-graph-body';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'eco-graph-canvas';
    this.canvas.setAttribute('role', 'img');
    this.ctx = this.canvas.getContext('2d');

    this.legendEl = document.createElement('div');
    this.legendEl.className = 'eco-graph-legend';

    const floraItem = createLegendItem('flora', FLORA_COLOR);
    const herbItem = createLegendItem('herbivores', HERBIVORE_COLOR);
    const carnItem = createLegendItem('carnivores', CARNIVORE_COLOR);
    this.floraLabelEl = floraItem.labelEl;
    this.herbLabelEl = herbItem.labelEl;
    this.carnLabelEl = carnItem.labelEl;
    this.floraValueEl = floraItem.valueEl;
    this.herbValueEl = herbItem.valueEl;
    this.carnValueEl = carnItem.valueEl;

    this.legendEl.append(floraItem.root, herbItem.root, carnItem.root);
    this.body.append(this.canvas, this.legendEl);
    this.root.append(this.header, this.body);
    mount.append(this.root);

    this.applyLocale();
    this.unsubscribeLocale = this.i18n.onChange(() => {
      if (this.disposed) {
        return;
      }
      this.applyLocale();
      if (this.visible && !this.collapsed) {
        this.redraw();
      }
    });

    this.redraw();
  }

  pushSample(sample: EcosystemSample): void {
    if (this.disposed) {
      return;
    }
    const flora = sanitizeCount(sample.flora);
    const herb = sanitizeCount(sample.herbivores);
    const carn = sanitizeCount(sample.carnivores);

    const idx = this.writeIndex;
    this.floraBuf[idx] = flora;
    this.herbBuf[idx] = herb;
    this.carnBuf[idx] = carn;

    this.writeIndex = (idx + 1) % BUFFER_CAPACITY;
    if (this.sampleCount < BUFFER_CAPACITY) {
      this.sampleCount += 1;
    }

    if (flora !== this.lastFlora) {
      this.lastFlora = flora;
      this.floraValueEl.textContent = String(Math.round(flora));
    }
    if (herb !== this.lastHerb) {
      this.lastHerb = herb;
      this.herbValueEl.textContent = String(Math.round(herb));
    }
    if (carn !== this.lastCarn) {
      this.lastCarn = carn;
      this.carnValueEl.textContent = String(Math.round(carn));
    }

    if (this.visible && !this.collapsed) {
      this.redraw();
    }
  }

  setVisible(visible: boolean): void {
    if (this.disposed || this.visible === visible) {
      return;
    }
    this.visible = visible;
    this.root.hidden = !visible;
    if (visible && !this.collapsed) {
      this.redraw();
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
    const title = this.i18n.t('ecoGraph.title');
    this.titleEl.textContent = title;
    this.root.setAttribute('aria-label', title);

    this.toggleBtn.textContent = this.i18n.t('ecoGraph.toggle');
    this.toggleBtn.title = this.i18n.t('ecoGraph.toggleTooltip');
    this.toggleBtn.setAttribute('aria-label', this.i18n.t('ecoGraph.toggleTooltip'));

    this.floraLabelEl.textContent = this.i18n.t('ecoGraph.flora');
    this.herbLabelEl.textContent = this.i18n.t('ecoGraph.herbivores');
    this.carnLabelEl.textContent = this.i18n.t('ecoGraph.carnivores');

    this.canvas.setAttribute('aria-label', title);
  }

  private redraw(): void {
    const ctx = this.ctx;
    if (!ctx) {
      return;
    }
    const cssW = this.canvas.clientWidth;
    const cssH = this.canvas.clientHeight;
    if (cssW <= 0 || cssH <= 0) {
      return;
    }

    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
    const backingW = Math.round(cssW * dpr);
    const backingH = Math.round(cssH * dpr);
    if (this.canvas.width !== backingW || this.canvas.height !== backingH) {
      this.canvas.width = backingW;
      this.canvas.height = backingH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const plotW = Math.max(1, cssW - PAD_X * 2);
    const plotH = Math.max(1, cssH - PAD_Y * 2);
    const bottomY = PAD_Y + plotH;

    // Subtle horizontal reference grid
    ctx.lineWidth = 1;
    ctx.strokeStyle = GRID_COLOR;
    ctx.beginPath();
    ctx.moveTo(PAD_X, PAD_Y);
    ctx.lineTo(PAD_X + plotW, PAD_Y);
    ctx.moveTo(PAD_X, PAD_Y + plotH * 0.5);
    ctx.lineTo(PAD_X + plotW, PAD_Y + plotH * 0.5);
    ctx.stroke();

    ctx.strokeStyle = BASELINE_COLOR;
    ctx.beginPath();
    ctx.moveTo(PAD_X, bottomY);
    ctx.lineTo(PAD_X + plotW, bottomY);
    ctx.stroke();

    const count = this.sampleCount;
    if (count === 0) {
      return;
    }

    const startIdx = (this.writeIndex - count + BUFFER_CAPACITY) % BUFFER_CAPACITY;
    this.drawSeries(ctx, this.floraBuf, startIdx, count, plotW, plotH, bottomY, FLORA_COLOR);
    this.drawSeries(ctx, this.herbBuf, startIdx, count, plotW, plotH, bottomY, HERBIVORE_COLOR);
    this.drawSeries(ctx, this.carnBuf, startIdx, count, plotW, plotH, bottomY, CARNIVORE_COLOR);
  }

  private drawSeries(
    ctx: CanvasRenderingContext2D,
    buffer: Float32Array,
    startIdx: number,
    count: number,
    plotW: number,
    plotH: number,
    bottomY: number,
    color: string,
  ): void {
    let maxVal = 0;
    for (let i = 0; i < count; i += 1) {
      const value = buffer[(startIdx + i) % BUFFER_CAPACITY];
      if (value > maxVal) {
        maxVal = value;
      }
    }
    const scaleMax = maxVal > 0 ? maxVal : 1;

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.65;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    if (count === 1) {
      const value = buffer[startIdx];
      const y = bottomY - (value / scaleMax) * plotH;
      ctx.beginPath();
      ctx.arc(PAD_X + plotW, y, 2.2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    const stepX = plotW / (BUFFER_CAPACITY - 1);
    const offsetX = PAD_X + (BUFFER_CAPACITY - count) * stepX;

    ctx.beginPath();
    for (let i = 0; i < count; i += 1) {
      const value = buffer[(startIdx + i) % BUFFER_CAPACITY];
      const x = offsetX + i * stepX;
      const y = bottomY - (value / scaleMax) * plotH;
      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    const lastValue = buffer[(startIdx + count - 1) % BUFFER_CAPACITY];
    const lastX = offsetX + (count - 1) * stepX;
    const lastY = bottomY - (lastValue / scaleMax) * plotH;
    ctx.beginPath();
    ctx.arc(lastX, lastY, 2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function sanitizeCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function createLegendItem(
  kind: 'flora' | 'herbivores' | 'carnivores',
  color: string,
): { root: HTMLElement; labelEl: HTMLElement; valueEl: HTMLElement } {
  const root = document.createElement('span');
  root.className = 'eco-graph-legend-item';
  root.dataset.series = kind;

  const swatch = document.createElement('span');
  swatch.className = 'eco-graph-swatch';
  swatch.style.backgroundColor = color;
  swatch.setAttribute('aria-hidden', 'true');

  const labelEl = document.createElement('span');
  labelEl.className = 'eco-graph-legend-label';

  const valueEl = document.createElement('span');
  valueEl.className = 'eco-graph-legend-value';
  valueEl.textContent = '–';

  root.append(swatch, labelEl, valueEl);
  return { root, labelEl, valueEl };
}
