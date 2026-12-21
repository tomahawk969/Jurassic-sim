import type { FieldStudy } from '../world/fieldStudy';
import type { FaunaDiet } from '../data/types';
import { SimulationClock } from '../core/time';

export function clockLabel(days: number) {
  const minutes = Math.floor((days % 1) * 1440 + 1e-7);
  return [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

export type SeriesColors = Record<FaunaDiet, string>;
export const symbols = { herbivore: '●', carnivore: '▲', piscivore: '◆' };

// The chart and the map share diet colors. Breakpoints are spaced in simulated time.
export function drawPopulation(
  canvas: HTMLCanvasElement,
  study: FieldStudy,
  inks: SeriesColors,
  labels: (s: string) => string,
) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const k = Math.min(devicePixelRatio, 2);
  const c = canvas.getContext('2d')!;
  if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(h * k)) {
    canvas.width = Math.round(w * k);
    canvas.height = Math.round(h * k);
  }
  c.setTransform(k, 0, 0, k, 0, 0);
  c.clearRect(0, 0, w, h);
  const neutral = getComputedStyle(canvas).color;
  const { groups, points } = study.population;
  const start = points[0].time,
    end = Math.max(start + 30, study.time);
  const latest = study.fauna.getStats().bySpecies;
  const current = {
    herbivore: 0,
    carnivore: 0,
    piscivore: 0,
    time: study.time,
    climate: study.climate,
  };
  for (const s of study.fauna.speciesList) current[s.diet] += latest[s.id];
  const rows = [...points, current];
  const peak = Math.ceil(Math.max(8, ...rows.flatMap((p) => groups.map((g) => p[g]))) / 10) * 10;
  const x = (time: number) => 23 + ((w - 45) * (time - start)) / (end - start);
  const y = (v: number) => h - 23 - (v / peak) * (h - 45);
  c.lineWidth = 1;
  c.font = '11px system-ui';
  c.fillStyle = c.strokeStyle = neutral;
  // Label contiguous runs of the externally selected climate. Narrow intervals
  // keep their divider and omit the label when there is too little room.
  c.textAlign = 'center';
  let from = start,
    mode = rows[0].climate;
  for (let i = 1; i < rows.length; i++) {
    const point = rows[i];
    if (point.climate === mode && i < rows.length - 1) continue;
    const lo = x(from),
      hi = x(point.time),
      title = labels(mode);
    if (mode !== 'auto') {
      c.globalAlpha = 0.09;
      c.fillRect(lo, 15, hi - lo, h - 38);
      c.globalAlpha = 1;
      if (hi - lo > c.measureText(title).width + 8) c.fillText(title, (lo + hi) / 2, 11);
    }
    if (point.climate !== mode) {
      c.globalAlpha = 0.4;
      c.fillRect(hi, 15, 1, h - 38);
      c.globalAlpha = 1;
    }
    from = point.time;
    mode = point.climate;
  }
  c.textAlign = 'right';
  for (const n of [0, peak / 2, peak]) {
    c.fillText(String(n), 18, y(n) + 4);
    c.globalAlpha = 0.18;
    c.beginPath();
    c.moveTo(x(start), y(n));
    c.lineTo(x(end), y(n));
    c.stroke();
    c.globalAlpha = 1;
  }
  c.textAlign = 'center';
  const ticks = w < 420 ? 3 : 5;
  for (let i = 0; i < ticks; i++) {
    const t = start + ((end - start) * i) / (ticks - 1);
    c.fillText(
      clockLabel(SimulationClock.FOREST_START + t / SimulationClock.DAY_DURATION_SECONDS),
      x(t),
      h - 4,
    );
  }
  for (const g of groups) {
    c.strokeStyle = c.fillStyle = inks[g];
    c.lineWidth = 2.1;
    c.setLineDash(g === 'piscivore' ? [3, 3] : g === 'carnivore' ? [8, 3] : []);
    c.beginPath();
    for (const p of rows) c.lineTo(x(p.time), y(p[g]));
    c.stroke();
    c.setLineDash([]);
    c.font = '12px system-ui';
    c.fillText(symbols[g], x(current.time), y(current[g]) + 4);
  }
  canvas.setAttribute('aria-label', groups.map((g) => labels(g) + ' ' + current[g]).join(', '));
}
