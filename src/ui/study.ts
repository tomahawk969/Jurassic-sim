import { familyLabel } from '../fauna/nests';
import { Specimen } from './specimen';
import { drawPopulation, clockLabel, symbols } from './populationPlot';
import { activityKey } from '../fauna/ecology';
import { SimulationClock } from '../core/time';
import { ERA_ORDER } from '../data/eras/eraRegistry';
import type { EraId, FaunaRecord, LocaleCode } from '../data/types';
import { NestSearch, FieldStudy, type Climate } from '../world/fieldStudy';
import { I18n, loadStoredLocale, SUPPORTED_LOCALES } from './i18n';
import { StudyMap, colors } from './studyMap';
import './study.css';

const memoryColors = { water: '#77d9f7', food: colors.herbivore, danger: colors.carnivore };
export function showStudy(root: HTMLElement, fallback = false) {
  const i18n = new I18n(loadStoredLocale() ?? 'th');
  const t = (key: string) => i18n.t('study.' + key);
  const name = (species: string) => i18n.t('species.fauna.' + species + '.name');
  const button = (id: string) => '<button id="' + id + '" data-label="' + id + '"></button>';
  const climates: Climate[] = ['auto', 'dry', 'rain'];
  root.className = 'study';
  root.innerHTML = `<div class="study-wrap">
    <header><div class="study-brand"><svg viewBox="0 0 44 44" width="42" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
      <circle cx="22" cy="22" r="21"/><path d="M11 35L32 9Q6 12 15 30Q33 33 32 9M19 25L18 16M23 20L23 14M19 25L29 24M23 20L30 19"/></svg>
      <div><small>JURASSIC SIM &nbsp; / &nbsp; V9</small><h1 data-label="title"></h1></div></div>
      <nav><select id="study-era">${ERA_ORDER.map((id) => '<option value="' + id + '"></option>').join('')}</select>
      <select id="study-lang">${SUPPORTED_LOCALES.map((l) => '<option value="' + l + '">' + i18n.t('language.' + l) + '</option>').join('')}</select>
      ${button('gallery')}${button('models')}<button id="scene">3D</button></nav>
    </header>
    <main><section class="study-area">
      <div class="study-map"><canvas></canvas>
      <div class="compass">N<svg viewBox="0 0 24 32" width="21" fill="currentColor"><path d="M12 0L22 30L12 23L2 30Z"/><path fill="#526957" d="M12 5L19 26L12 21Z"/></svg></div>
      <div class="map-scale">50 <span data-label="meter"></span></div>
      <div class="map-time"></div></div>
      <div class="history"><b data-label="history"></b>
      <div class="legend"></div>
      <canvas class="population" role="img"></canvas></div>
    </section>
    <aside><section class="study-block controls">
      <div class="study-row"><button id="pause"></button><div class="seg speed">${[1, 5, 20].map((n) => '<button data-speed="' + n + '">' + n + '×</button>').join('')}</div>${button('reset')}</div>
      <div class="seg climate"><button id="findNest"></button>${climates.map(button).join('')}</div>
      <div class="totals"></div>
    </section>
    <section class="study-block detail">
      <div class="study-row"><small data-label="track"></small><div class="cycle"><button id="prevAnimal">‹</button><button id="nextAnimal">›</button></div></div>
      <div class="portrait"><canvas></canvas><button id="turn">↻</button></div>
      <div class="animal"></div>
    </section>
    <section class="study-block journal"><div class="study-row"><b data-label="log"></b><small class="water-level"></small></div><div class="events"></div></section>
    </aside></main>
    <footer>${fallback ? '<span data-label="unsupported"></span> ' : ''}<span data-label="note"></span></footer>
    </div>`;
  const el = <T extends HTMLElement = HTMLElement>(selector: string) =>
    root.querySelector<T>(selector)!;
  const canvas = el<HTMLCanvasElement>('canvas');
  const graph = el<HTMLCanvasElement>('.population');
  const portrait = el<HTMLCanvasElement>('.portrait canvas');
  const viewer = new Specimen(portrait);
  let tracked: FaunaRecord | undefined;
  el('#turn').onclick = () => viewer.turn(Math.PI / 4);
  const era = el<HTMLSelectElement>('#study-era');
  const lang = el<HTMLSelectElement>('#study-lang');
  const search = new NestSearch();
  const jump = el('#findNest');
  let missed = false;
  jump.onclick = () => {
    missed = false;
    paused = true;
    if (search.active) search.cancel();
    else search.start(study);
    render();
  };
  const pause = el('#pause');
  const speedButtons = root.querySelectorAll<HTMLButtonElement>('[data-speed]');
  let study: FieldStudy,
    map: StudyMap,
    selected = -1;
  let paused = false,
    speed = 5,
    elapsed = 0,
    last = performance.now();
  era.value = 'jurassic';
  lang.value = i18n.getLocale();

  function localize() {
    document.title = 'Jurassic Sim V9 · ' + t('title');
    root
      .querySelectorAll<HTMLElement>('[data-label]')
      .forEach((e) => (e.textContent = t(e.dataset.label!)));
    for (const option of era.options) option.textContent = i18n.t('era.' + option.value + '.name');
    era.setAttribute('aria-label', i18n.t('era.label'));
    lang.setAttribute('aria-label', i18n.t('language.label'));
    canvas.setAttribute('aria-label', t('track'));
    portrait.setAttribute('aria-label', t('portrait'));
    el('#turn').setAttribute('aria-label', t('turn'));
    el('#turn').title = t('turn');
    el('#prevAnimal').setAttribute('aria-label', t('animals') + ' −1');
    el('#nextAnimal').setAttribute('aria-label', t('animals') + ' +1');
  }

  const living = () => study.fauna.getPool().filter((a) => a.active && a.state !== 'die');
  function profile(a: FaunaRecord) {
    const memory = (['water', 'food', 'danger'] as const).filter((k) => a.mind[k]);
    const stats = [
      ['health', a.health],
      ['energy', a.energy],
      ['hunger', a.hunger],
      ['thirst', a.thirst],
      ['stress', a.mind.stress],
    ] as const;
    return `<h2>${name(a.speciesId)} <small>#${a.mind.serial}</small></h2>
      <div class="animal-meta">${i18n.t('ageStage.' + a.ageStage)} &nbsp; · &nbsp; ${i18n.t(activityKey(a))}${familyLabel(a, study.fauna.nests, t)}</div>
      <div class="indicators">${stats
        .map(([key, n], i) => {
          const pct = Math.round(100 * n);
          return (
            '<div><span>' +
            t(key) +
            '</span><div><i style="background:' +
            (i < 2 ? '#94dcaf' : i === 3 ? '#78cae6' : '#ebac77') +
            ';width:' +
            pct +
            '%"></i></div><span>' +
            pct +
            '%</span></div>'
          );
        })
        .join('')}</div>
      <div class="memory">${t('memory')} &nbsp; ${memory.map((k) => '<span style="color:' + memoryColors[k] + '">● ' + t(k) + '</span>').join(' &nbsp; ') || t('empty')}</div>`;
  }

  function render() {
    const list = living();
    const a = list.find((a) => a.mind.serial === selected) ?? list[0];
    tracked = a;
    selected = a?.mind.serial ?? -1;
    drawPopulation(graph, study, colors, t);
    el('.legend').innerHTML = study.population.groups
      .map((key) => {
        const count = list.filter(
          (r) => study.fauna.speciesList.find((s) => s.id === r.speciesId)?.diet === key,
        ).length;
        return (
          '<span><i style="color:' +
          colors[key] +
          '">' +
          symbols[key] +
          '</i> ' +
          t(key) +
          ' ' +
          count +
          '</span>'
        );
      })
      .join('');
    map.draw(list, a, a ? name(a.speciesId) + '  #' + selected : '');
    const s = study.fauna.getStats();
    el('.map-time').textContent =
      (paused ? '' : '● ') +
      t('day') +
      ' ' +
      (Math.floor(study.days) + 1) +
      '   ·   ' +
      clockLabel(study.days);
    el('.water-level').textContent =
      t('level') +
      ' ' +
      (study.offset >= 0 ? '+' : '') +
      study.offset.toFixed(2) +
      ' ' +
      t('meter');
    el('.totals').innerHTML = Object.entries({
      animals: list.length,
      plants: study.flora.getLivingCount(),
      nests: study.fauna.nests.length,
      births: s.births,
      deaths: s.deaths,
      migrations: s.migrations,
    })
      .map(([key, n]) => '<div><strong>' + n.toLocaleString('en') + '</strong>' + t(key) + '</div>')
      .join('');
    el('.animal').innerHTML = a ? profile(a) : t('empty');
    const notes = study.fauna.events.slice(0, 4);
    el('.events').innerHTML =
      notes
        .map(
          (ev) =>
            '<div><time>' +
            clockLabel(study.days - (study.time - ev.time) / SimulationClock.DAY_DURATION_SECONDS) +
            '</time><span>' +
            name(ev.species) +
            ' #' +
            ev.serial +
            '</span><span>' +
            t(ev.kind) +
            '</span></div>',
        )
        .join('') || t('start');
    jump.textContent = t(search.active ? 'stopSearch' : missed ? 'noNest' : 'findNest');
    pause.textContent = paused ? t('play') : t('pause');
    pause.classList.toggle('paused', paused);
    speedButtons.forEach((b) =>
      b.setAttribute('aria-pressed', String(speed === Number(b.dataset.speed))),
    );
    climates.forEach((c) => el('#' + c).setAttribute('aria-pressed', String(c === study.climate)));
  }
  function restart() {
    search.cancel();
    missed = false;
    study?.dispose();
    study = new FieldStudy(era.value as EraId);
    map = new StudyMap(canvas, study);
    selected = -1;
    elapsed = 0;
    last = performance.now();
    render();
  }
  function cycle(dir: number) {
    const list = living();
    selected =
      list[(list.findIndex((a) => a.mind.serial === selected) + dir + list.length) % list.length]
        ?.mind.serial ?? -1;
    render();
  }
  el('#prevAnimal').onclick = () => cycle(-1);
  el('#nextAnimal').onclick = () => cycle(1);
  canvas.onclick = (e) => {
    selected = map.nearest(e, living())?.mind.serial ?? -1;
    render();
  };
  era.onchange = restart;
  lang.onchange = () => {
    i18n.setLocale(lang.value as LocaleCode);
    localize();
    render();
  };
  speedButtons.forEach(
    (b) =>
      (b.onclick = () => {
        speed = Number(b.dataset.speed);
        render();
      }),
  );
  climates.forEach(
    (c) =>
      (el('#' + c).onclick = () => {
        study.setClimate(c);
        render();
      }),
  );
  pause.onclick = () => {
    search.cancel();
    missed = false;
    paused = !paused;
    render();
  };
  el('#reset').onclick = restart;
  el('#models').onclick = () => {
    location.hash = 'models?turn';
  };
  el('#gallery').onclick = () => {
    location.hash = 'gallery';
    location.reload();
  };
  el('#scene').onclick = () => {
    location.hash = '';
    location.reload();
  };
  document.fonts.ready.then(() => render());
  localize();
  restart();
  new ResizeObserver(() => drawPopulation(graph, study, colors, t)).observe(graph);
  let previous = -1;
  function animate(now: number) {
    if (search.active) {
      const parent = search.step(study);
      if (!search.active) {
        missed = !parent;
        if (parent) selected = parent.mind.serial;
        render();
      } else el('.map-time').textContent = clockLabel(study.days) + ' …';
    } else if (!paused) {
      elapsed += Math.min(0.12, Math.max(0, (now - last) / 1000)) * speed;
      while (elapsed >= 0.25) {
        study.tick();
        elapsed -= 0.25;
      }
      if (study.time !== previous) {
        previous = study.time;
        render();
      }
    }
    if (!document.hidden) viewer.draw(study, tracked, now, paused);
    last = now;
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);
}
