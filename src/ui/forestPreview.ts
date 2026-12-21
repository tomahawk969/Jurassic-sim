import { ERA_ORDER } from '../data/eras/eraRegistry';
import type { EraId, LocaleCode } from '../data/types';
import { I18n } from './i18n';
import './forestPreview.css';

// A small, navigable contact sheet for browsers without a WebGL 2 context.
// All photographs here are captures of the same valley in the simulation.
export function showForestPreview(root: HTMLElement, i18n: I18n) {
  const embedded = JSON.parse(document.querySelector('#embedded-views')?.textContent || '{}');
  const image = (id: string) => embedded[id] ?? './preview/' + id + '.jpg';
  let era: EraId = 'jurassic';
  let view = 'lake';
  const t = (key: string) => i18n.t(key);

  root.className = 'forest-plates';
  root.innerHTML = `
    <img class="plate-photo" alt="">
    <header>
      <strong><svg width="34" height="34" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="1.65" aria-hidden="true">
      <path d="M4 31L29 5M11 24Q1 8 30 4Q30 31 11 24ZM11 24L11 14M17 18L17 9M17 18L25 18M22 13L28 13"/></svg>
      JURASSIC SIM <small>V5.2</small></strong>
      <select id="plate-lang"><option value="en">English</option><option value="th">ไทย</option><option value="lo">ລາວ</option></select>
    </header>
    <section aria-live="polite">
      <div class="plate-period"></div><h1></h1><p></p>
      <div class="plate-switch"><button data-view="lake"></button><button data-view="forest"></button></div>
    </section>
    <nav>${ERA_ORDER.map((id) => `<button data-era="${id}"><img src="${image(id + '-lake')}" alt=""><span></span></button>`).join('')}</nav>
    <footer><span></span><button></button></footer>`;
  const photo = root.querySelector<HTMLImageElement>('.plate-photo')!;
  const language = root.querySelector<HTMLSelectElement>('select')!;
  const retry = root.querySelector<HTMLButtonElement>('footer button')!;
  function render() {
    language.value = i18n.getLocale();
    language.setAttribute('aria-label', t('language.label'));
    const title = t('era.' + era + '.name');
    photo.src = image(era + '-' + view);
    photo.alt = title + ' · ' + t('preview.' + view);
    root.querySelector('h1')!.textContent = title;
    root.querySelector('p')!.textContent = t('era.' + era + '.description');
    root.querySelector('.plate-period')!.textContent =
      t('preview.caption') + '   /   ' + t('era.' + era + '.period');
    root.querySelector('nav')!.setAttribute('aria-label', t('era.label'));
    root.querySelectorAll<HTMLButtonElement>('[data-era]').forEach((button) => {
      const id = button.dataset.era!;
      button.setAttribute('aria-pressed', String(id === era));
      button.querySelector('span')!.textContent = t('era.' + id + '.name');
    });
    root.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button) => {
      button.textContent = t('preview.' + button.dataset.view);
      button.setAttribute('aria-pressed', String(button.dataset.view === view));
    });
    root.querySelector('footer span')!.textContent = t('preview.caption');
    retry.textContent = t('study.title');
  }
  language.onchange = () => {
    i18n.setLocale(language.value as LocaleCode);
    render();
  };
  retry.onclick = () => {location.hash='ecology';location.reload();};
  root.querySelectorAll<HTMLButtonElement>('[data-era],[data-view]').forEach((button) => {
    button.onclick = () => {
      if (button.dataset.era) era = button.dataset.era as EraId;
      if (button.dataset.view) view = button.dataset.view;
      render();
    };
  });
  render();
}
