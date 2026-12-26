import type { FaunaRecord } from '../data/types';
import type { FieldStudy } from '../world/fieldStudy';

export const colors = { herbivore: '#a6fa95', carnivore: '#ff966f', piscivore: '#ffdc7b' };
const size = 1000;
const px = (coord: number) => (coord + 250) * 2;
type Point = { x: number; z: number };

// Cache elevation, hillshade and contour lines separately from the changing waterline.
export class StudyMap {
  private readonly terrain = document.createElement('canvas');
  private readonly ground: ImageData;
  private readonly elevation = new Float32Array(size * size);
  private readonly trails = new Map<number, Point[]>();
  private readonly ctx: CanvasRenderingContext2D;
  private lastTime = -1;
  private lastOffset = Infinity;
  private lastPlants = -Infinity;

  constructor(
    readonly canvas: HTMLCanvasElement,
    private study: FieldStudy,
    private palette: typeof colors = colors,
  ) {
    this.terrain.width = canvas.width = size;
    this.terrain.height = canvas.height = size;
    this.ctx = canvas.getContext('2d')!;
    this.ground = this.ctx.createImageData(size, size);
    const data = this.ground.data;
    let noise = 71;
    for (let i = 0; i < this.elevation.length; i++) {
      const x = i % size,
        z = Math.floor(i / size);
      const { h, nx, nz, moisture } = study.terrain.sampleSurface(x / 2 - 250, z / 2 - 250);
      this.elevation[i] = h;
      const hill = Math.min(1, Math.max(0, (h - 10) / 30));
      const contour =
        Math.floor(h / 3) !== Math.floor(this.elevation[i - 1] / 3) ||
        Math.floor(h / 3) !== Math.floor(this.elevation[i - size] / 3);
      noise = (Math.imul(1664525, noise) + 1013904223) >>> 0;
      const light = Math.max(0.38, 1 - 0.66 * nx - 0.73 * nz) * (contour ? 0.74 : 1);
      const grain = (noise / 4294967296 - 0.5) * 12;
      data[i * 4] = (104 - 57 * moisture + 32 * hill) * light + grain;
      data[i * 4 + 1] = (121 - 15 * moisture + 3 * hill) * light + grain;
      data[i * 4 + 2] = (69 + 9 * moisture + 22 * hill) * light + grain;
      data[i * 4 + 3] = 255;
    }
  }

  private landscape() {
    const { study } = this;
    if (Math.abs(study.offset - this.lastOffset) < 0.075 && study.time - this.lastPlants < 12)
      return;
    this.lastPlants = study.time;
    this.lastOffset = study.offset;
    const level = study.terrain.getEffectiveWaterLevel();
    const c = this.terrain.getContext('2d')!;
    const frame = c.createImageData(size, size);
    const d = frame.data;
    d.set(this.ground.data);
    for (let i = 0; i < this.elevation.length; i++) {
      const depth = level - this.elevation[i];
      if (depth < -0.42) continue;
      const surf = Math.exp(-Math.max(0, depth) * 1.2);
      const j = 4 * i;
      d[j] = depth < 0 ? 162 : 22 + surf * 55;
      d[j + 1] = depth < 0 ? 152 : 75 + surf * 88;
      d[j + 2] = depth < 0 ? 105 : 88 + surf * 76;
    }
    c.putImageData(frame, 0, 0);
    for (const p of study.flora.getPool()) {
      if (!p.active || p.stage === 'seed' || p.stage === 'dead' || p.y < level) continue;
      const x = px(p.x),
        z = px(p.z);
      const radius = p.stage === 'sapling' ? 1.5 : 2.2 + Math.min(6, p.heightScale * 0.22);
      c.fillStyle = '#0d271c65';
      c.beginPath();
      c.arc(x + 2, z + 2, radius * 1.4, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = p.health > 0.5 ? '#254f35b8' : '#a59352b8';
      c.beginPath();
      c.arc(x, z, radius, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#c2d77654';
      c.beginPath();
      c.arc(x - radius * 0.4, z - radius * 0.4, radius * 0.65, 0, Math.PI * 2);
      c.fill();
    }
    c.strokeStyle = '#f4ffda26';
    c.lineWidth = 1;
    for (let i = 100; i < size; i += 100) {
      c.beginPath();
      c.moveTo(i, 0);
      c.lineTo(i, size);
      c.moveTo(0, i);
      c.lineTo(size, i);
      c.stroke();
    }
  }

  draw(animals: FaunaRecord[], selected: FaunaRecord | undefined, label: string) {
    const { ctx: c, study } = this;
    this.landscape();
    c.drawImage(this.terrain, 0, 0);
    // Sample terrain height at each impact, so rings never appear on dry land.
    if (study.rainIntensity > 0.05) {
      const level = study.terrain.getEffectiveWaterLevel();
      c.save();
      c.lineWidth = 1.25;
      for (let i = 0; i < 1800 * study.rainIntensity; i++) {
        const phase = study.time * 0.7 + i * 0.071;
        const seed = Math.imul(i + Math.floor(phase) * 317, 1597334677) >>> 0;
        const x = seed % size,
          z = Math.floor(seed / 65536) % size;
        if (this.elevation[z * size + x] > level - 0.06) continue;
        const age = phase % 1;
        c.strokeStyle = 'rgba(207,242,255,' + (1 - age) * 0.68 + ')';
        c.beginPath();
        c.arc(x, z, 1 + 5 * age, 0, Math.PI * 2);
        c.stroke();
      }
      c.restore();
    }
    const sample = study.time - this.lastTime >= 0.5;
    if (sample) {
      this.lastTime = study.time;
      for (const id of this.trails.keys())
        if (!animals.some((a) => a.mind.serial === id)) this.trails.delete(id);
    }
    if (selected) {
      const { danger, food, water } = selected.mind;
      for (const [p, color] of [
        [danger, '#ff8671'],
        [food, colors.herbivore],
        [water, '#77eaff'],
      ] as const) {
        if (!p) continue;
        c.beginPath();
        c.arc(px(p.x), px(p.z), p === danger ? 76 : 25, 0, Math.PI * 2);
        c.fillStyle = color + '33';
        c.strokeStyle = color;
        c.lineWidth = 2;
        c.fill();
        c.stroke();
      }
      if (['drink', 'graze', 'hunt', 'reproduce'].includes(selected.state)) {
        const target = study.fauna.getAnimalById(selected.targetAnimalId) ?? {
          x: selected.targetX,
          z: selected.targetZ,
        };
        c.setLineDash([7, 8]);
        c.lineWidth = 2.5;
        c.strokeStyle = '#fffadb';
        c.beginPath();
        c.moveTo(px(selected.x), px(selected.z));
        c.lineTo(px(target.x), px(target.z));
        c.stroke();
        c.setLineDash([]);
      }
    }
    for (const a of animals) {
      const color = this.palette[study.fauna.speciesList.find((s) => s.id === a.speciesId)!.diet];
      const trail = this.trails.get(a.mind.serial) ?? [];
      if (sample) {
        trail.push({ x: a.x, z: a.z });
        if (trail.length > 34) trail.shift();
        this.trails.set(a.mind.serial, trail);
      }
      c.strokeStyle = color;
      for (let i = 1; i < trail.length; i++) {
        const p = trail[i - 1],
          q = trail[i];
        c.globalAlpha = ((a === selected ? 0.98 : 0.58) * i) / trail.length;
        c.lineWidth = ((a === selected ? 6 : 4) * i) / trail.length;
        c.beginPath();
        c.moveTo(px(p.x), px(p.z));
        c.lineTo(px(q.x), px(q.z));
        c.stroke();
      }
      c.globalAlpha = 1;
      const x = px(a.x),
        y = px(a.z);
      c.save();
      c.translate(x, y);
      c.rotate(-a.heading);
      if (a.state === 'hunt' || a.state === 'flee') {
        c.strokeStyle = '#ff8769c9';
        c.lineWidth = 2;
        c.beginPath();
        c.arc(0, 0, 13 + 4 * Math.sin(study.time * 3), 0, 2 * Math.PI);
        c.stroke();
      }
      c.fillStyle = color;
      c.strokeStyle = '#112a21';
      c.lineWidth = 2.8;
      c.beginPath();
      c.moveTo(0, 13);
      c.lineTo(-7, 1);
      c.arc(0, 0, 7, Math.PI, Math.PI * 2);
      c.closePath();
      c.fill();
      c.stroke();
      c.restore();
    }
    for (const nest of study.fauna.nests) {
      c.save();
      c.translate(px(nest.x), px(nest.z));
      c.fillStyle = '#422e1e';
      c.beginPath();
      c.arc(0, 0, 16, 0, 2 * Math.PI);
      c.fill();
      c.strokeStyle = nest.flooded > 0 ? '#fd886f' : '#ffe282';
      c.lineWidth = 4;
      c.beginPath();
      c.arc(0, 0, 15, -Math.PI / 2, (nest.progress * 2 - 0.5) * Math.PI);
      c.stroke();
      c.fillStyle = nest.attended ? '#fff6c7' : '#d6ccc1';
      c.beginPath();
      c.ellipse(0, 0, 6, 9, 0.27, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
    if (!selected) return;
    const x = px(selected.x),
      y = px(selected.z);
    c.beginPath();
    c.arc(x, y, 18, 0, Math.PI * 2);
    c.lineWidth = 3.5;
    c.strokeStyle = '#fffbee';
    c.stroke();
    c.font = '600 23px "Noto Sans Thai", "Noto Sans Lao", "Noto Sans"';
    const w = c.measureText(label).width + 38;
    const left = Math.max(5, Math.min(size - w - 5, x - w / 2)),
      top = y > 82 ? y - 76 : y + 28;
    c.fillStyle = '#0c211df5';
    c.beginPath();
    c.roundRect(left, top, w, 43, 10);
    c.fill();
    c.fillStyle = '#fffbee';
    c.textAlign = 'center';
    c.fillText(label, left + w / 2, top + 30);
  }

  nearest(e: MouseEvent, animals: FaunaRecord[]) {
    const rect = this.canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 500 - 250,
      z = ((e.clientY - rect.top) / rect.height) * 500 - 250;
    const distance = (a: Point) => Math.hypot(a.x - x, a.z - z);
    const nest = this.study.fauna.nests.find((n) => distance(n) < 10);
    const parent =
      nest && animals.find((a) => a.mind.serial === nest.first || a.mind.serial === nest.second);
    if (parent) return parent;
    return animals.slice().sort((a, b) => distance(a) - distance(b))[0];
  }
}
