import { familyLabel } from '../../src/fauna/nests';
import { NestSearch, FieldStudy, type Climate } from '../../src/world/fieldStudy';
import { StudyMap } from '../../src/ui/studyMap';
import { Specimen } from '../../src/ui/specimen';
import { activityKey } from '../../src/fauna/ecology';
import { ERA_ORDER } from '../../src/data/eras/eraRegistry';
import { clockLabel, drawPopulation, symbols } from '../../src/ui/populationPlot';
import { SimulationClock } from '../../src/core/time';
import type { EraId, FaunaRecord } from '../../src/data/types';
import th from '../../src/data/locales/th.json';

const host = document.getElementById('jurassic-valley')!;
const el = <T extends HTMLElement = HTMLElement>(attr: string) =>
  host.querySelector<T>('[data-' + attr + ']')!;
const era = host.querySelector('select')!;
const canvas = el<HTMLCanvasElement>('animal');
const area = el<HTMLCanvasElement>('map');
const chart = host.querySelector<HTMLCanvasElement>('.j-chart')!;
const view = new Specimen(canvas);
const search = new NestSearch();
const jump = el('findnest');
const play = el('play'),
  toggle = el('switch'),
  turn = el('turn');
const climateButtons = host.querySelectorAll<HTMLButtonElement>('[data-weather]');
const speedButtons = host.querySelectorAll<HTMLButtonElement>('[data-speed]');
const tr = (key: string) => (th as Record<string, string>)[key] ?? key;
const label = (key: string) => tr('study.' + key);
const speciesName = (species: string) => tr('species.fauna.' + species + '.name');
const inks = { herbivore: '', carnivore: '', piscivore: '' };
let study: FieldStudy, map: StudyMap | undefined, animal: FaunaRecord | undefined;
let speed = 5,
  paused = false,
  showMap = false,
  serial = 1,
  elapsed = 0,
  last = 0,
  visible = true;
let climate: Climate = 'auto';
type State = {
  modelContent?: { era?: EraId; climate?: Climate; serial?: number };
  privateContent?: { speed?: number; paused?: boolean; showMap?: boolean };
};
declare global {
  interface Window {
    openai?: { widgetState?: State; setWidgetState?: (state: State) => Promise<void> };
  }
}

function palette() {
  const item = document.createElement('span');
  host.append(item);
  for (const key of ['herbivore', 'carnivore', 'piscivore'] as const) {
    item.style.color =
      'var(--viz-series-' + { herbivore: 3, carnivore: 2, piscivore: 1 }[key] + ')';
    inks[key] = getComputedStyle(item).color;
  }
  item.remove();
}

function save() {
  window.openai
    ?.setWidgetState?.({
      modelContent: { era: study.eraId, climate, serial },
      privateContent: { speed, paused, showMap },
    })
    ?.catch(() => {});
}

const living = () => study.fauna.getPool().filter((a) => a.active && a.state !== 'die');
function set(key: string, value: string) {
  const field = el(key);
  if (field.textContent !== value) field.textContent = value;
}

function controls() {
  jump.textContent = label(search.active ? 'stopSearch' : 'findNest');
  play.textContent = paused ? 'เดินเวลา' : 'หยุด';
  toggle.textContent = showMap ? 'ดูโมเดล' : 'แผนที่';
  turn.hidden = showMap;
  area.hidden = !showMap;
  canvas.hidden = showMap;
  speedButtons.forEach((b) =>
    b.setAttribute('aria-pressed', String(speed === Number(b.dataset.speed))),
  );
  climateButtons.forEach((b) =>
    b.setAttribute('aria-pressed', String(climate === b.dataset.weather)),
  );
}

function render(now: number) {
  const list = living();
  animal = list.find((a) => a.mind.serial === serial) ?? list[0];
  serial = animal?.mind.serial ?? -1;
  const name = animal ? speciesName(animal.speciesId) + ' #' + serial : label('empty');
  set('name', name);
  if (showMap) {
    map ??= new StudyMap(area, study, inks);
    map.draw(list, animal, name);
  } else view.draw(study, animal, now, paused);
  set(
    'detail',
    animal
      ? tr('ageStage.' + animal.ageStage) +
          ' · ' +
          tr(activityKey(animal)) +
          familyLabel(animal, study.fauna.nests, label)
      : '',
  );
  const stats = study.fauna.getStats();
  const pct = (n: number) => Math.round(100 * n) + '%';
  if (animal) {
    const a = animal;
    const items = [
      ['health', a.health],
      ['hunger', a.hunger],
      ['thirst', a.thirst],
      ['stress', a.mind.stress],
    ] as const;
    el('vitals').innerHTML = items
      .map(([key, v]) => '<span>' + label(key) + ' ' + pct(v) + '</span>')
      .join('');
  } else el('vitals').replaceChildren();
  set('clock', 'วันที่ ' + (1 + Math.floor(study.days)) + ' · ' + clockLabel(study.days));
  set('water', 'ระดับน้ำ ' + (study.offset >= 0 ? '+' : '') + study.offset.toFixed(2) + ' ม.');
  const groups = study.population.groups;
  el('legend').innerHTML = groups
    .map((group) => {
      const n = study.fauna.speciesList
        .filter((s) => s.diet === group)
        .reduce((s, sp) => s + stats.bySpecies[sp.id], 0);
      return (
        '<span class="j-key"><span style="color:' +
        inks[group] +
        '">' +
        symbols[group] +
        '</span>' +
        label(group) +
        ' ' +
        n +
        '</span>'
      );
    })
    .join('');
  drawPopulation(chart, study, inks, label);
  el('summary').innerHTML = Object.entries({
    animals: list.length,
    plants: study.flora.getLivingCount(),
    nests: study.fauna.nests.length,
    births: stats.births,
    deaths: stats.deaths,
    migrations: stats.migrations,
  })
    .map(([k, n]) => '<span>' + label(k) + ' ' + n.toLocaleString('en') + '</span>')
    .join('');
  const ev = study.fauna.events[0];
  set(
    'log',
    ev
      ? clockLabel(SimulationClock.FOREST_START + ev.time / SimulationClock.DAY_DURATION_SECONDS) +
          ' · ' +
          speciesName(ev.species) +
          ' #' +
          ev.serial +
          ' ' +
          label(ev.kind)
      : label('start'),
  );
}

function init() {
  search.cancel();
  study?.dispose();
  map = undefined;
  study = new FieldStudy(era.value as EraId);
  elapsed = 0;
  last = performance.now();
}

function restore(state?: State) {
  const p = state?.privateContent,
    m = state?.modelContent;
  const id = m?.era && ERA_ORDER.includes(m.era) ? m.era : 'jurassic';
  if (!study || study.eraId !== id) {
    era.value = id;
    init();
  }
  serial = typeof m?.serial === 'number' && Number.isInteger(m.serial) ? m.serial : 1;
  speed = p?.speed && [1, 5, 20].includes(p.speed) ? p.speed : 5;
  paused = p?.paused === true;
  showMap = p?.showMap === true;
  climate = m?.climate === 'rain' || m?.climate === 'dry' ? m.climate : 'auto';
  if (study.climate !== climate) study.setClimate(climate);
  controls();
  render(performance.now());
}

function changed() {
  controls();
  render(performance.now());
  save();
}

function cycle(step: number) {
  const list = living();
  if (!list.length) return;
  const i = list.findIndex((a) => a.mind.serial === serial);
  for (let n = 1; n <= list.length; n++) {
    const a = list[(i + step * n + list.length) % list.length];
    if (showMap || a.speciesId !== animal?.speciesId || n === list.length) {
      serial =
        n === list.length && list.length > 1
          ? list[(i + step + list.length) % list.length].mind.serial
          : a.mind.serial;
      break;
    }
  }
  changed();
}

el('prev').onclick = () => cycle(-1);
el('next').onclick = () => cycle(1);
turn.onclick = () => {
  view.turn(Math.PI / 4);
  render(performance.now());
};
area.onclick = (e) => {
  serial = map?.nearest(e, living())?.mind.serial ?? serial;
  changed();
};
toggle.onclick = () => {
  showMap = !showMap;
  changed();
};
jump.onclick = () => {
  paused = true;
  elapsed = 0;
  if (search.active) search.cancel();
  else search.start(study);
  changed();
};
play.onclick = () => {
  search.cancel();
  paused = !paused;
  changed();
};
era.onchange = () => {
  init();
  serial = 1;
  study.setClimate(climate);
  changed();
};
speedButtons.forEach(
  (b) =>
    (b.onclick = () => {
      speed = Number(b.dataset.speed);
      changed();
    }),
);
climateButtons.forEach(
  (b) =>
    (b.onclick = () => {
      climate = b.dataset.weather as Climate;
      study.setClimate(climate);
      changed();
    }),
);

function frame(now: number) {
  if (!host.isConnected) {
    study.dispose();
    return;
  }
  if (visible && !document.hidden) {
    if (search.active) {
      const parent = search.step(study);
      if (!search.active) {
        if (parent) serial = parent.mind.serial;
        showMap = true;
        changed();
        if (!parent) set('log', label('noNest'));
      } else set('clock', clockLabel(study.days) + ' …');
      last = now;
      requestAnimationFrame(frame);
      return;
    }
    if (!paused) elapsed += Math.min(0.12, Math.max(0, (now - last) / 1000)) * speed;
    if (elapsed >= 0.25) {
      const start = performance.now();
      do {
        study.tick();
        elapsed -= 0.25;
      } while (elapsed >= 0.25 && performance.now() - start < 15);
      elapsed = Math.min(1, elapsed);
      render(now);
    } else if (!showMap) view.draw(study, animal, now, paused);
  }
  last = now;
  requestAnimationFrame(frame);
}

palette();
restore(window.openai?.widgetState);
el('loading').remove();
window.addEventListener('openai:set_globals', (e) => {
  const data = (e as CustomEvent).detail?.globals;
  if (data?.widgetState) restore(data.widgetState);
});
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', () => {
  palette();
  render(performance.now());
});
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
}).observe(host);
new ResizeObserver(() => drawPopulation(chart, study, inks, label)).observe(chart);
requestAnimationFrame(frame);
