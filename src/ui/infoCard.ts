import type {
  AnimalInfoCardData,
  InfoCardData,
  PlantInfoCardData,
} from '../data/types';
import type { I18n } from './i18n';

export interface InfoCardOptions {
  i18n: I18n;
  onClose: () => void;
  onFollowAnimal?: (animalId: number) => void;
}

interface BarElements {
  row: HTMLDivElement;
  label: HTMLSpanElement;
  fill: HTMLDivElement;
  value: HTMLSpanElement;
}

interface MetaElements {
  item: HTMLDivElement;
  term: HTMLElement;
  detail: HTMLElement;
}

/**
 * Glassmorphic inspection card for selected plants and animals.
 * Renders localized metadata, live physiological bars, and optional follow action
 * with zero hardcoded visible UI text and reactive I18n updates.
 */
export class InfoCardController {
  private readonly container: HTMLElement;
  private readonly i18n: I18n;
  private readonly onClose: () => void;
  private readonly onFollowAnimal?: (animalId: number) => void;
  private readonly unsubscribeI18n: () => void;

  private readonly root: HTMLElement;
  private readonly titleEl: HTMLHeadingElement;
  private readonly scientificEl: HTMLParagraphElement;
  private readonly followBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly primaryBadgeEl: HTMLSpanElement;
  private readonly secondaryBadgeEl: HTMLSpanElement;
  private readonly familyStatusEl: HTMLSpanElement;
  private readonly metaEls: [MetaElements, MetaElements, MetaElements, MetaElements];
  private readonly hungerBar: BarElements;
  private readonly thirstBar: BarElements;
  private readonly energyBar: BarElements;
  private readonly healthBar: BarElements;
  private readonly descriptionEl: HTMLParagraphElement;

  private data: InfoCardData | null = null;
  private uiHidden = false;
  private disposed = false;

  constructor(container: HTMLElement, options: InfoCardOptions) {
    this.container = container;
    this.i18n = options.i18n;
    this.onClose = options.onClose;
    this.onFollowAnimal = options.onFollowAnimal;

    this.root = document.createElement('aside');
    this.root.className = 'info-card glass-panel';
    this.root.setAttribute('role', 'region');
    this.root.hidden = true;

    // Header: common name, scientific name, and action buttons.
    const header = document.createElement('div');
    header.className = 'info-card-header';

    const heading = document.createElement('div');
    heading.className = 'info-card-heading';

    this.titleEl = document.createElement('h2');
    this.titleEl.className = 'info-card-title';

    this.scientificEl = document.createElement('p');
    this.scientificEl.className = 'info-card-scientific';

    heading.append(this.titleEl, this.scientificEl);

    const actions = document.createElement('div');
    actions.className = 'info-card-header-actions';

    this.followBtn = document.createElement('button');
    this.followBtn.type = 'button';
    this.followBtn.className = 'hud-btn info-card-follow-btn';
    this.followBtn.dataset.action = 'info-card-follow';
    this.followBtn.hidden = true;
    this.followBtn.addEventListener('click', () => {
      if (this.data?.kind === 'animal' && this.onFollowAnimal) {
        this.onFollowAnimal(this.data.animalId);
      }
    });

    this.closeBtn = document.createElement('button');
    this.closeBtn.type = 'button';
    this.closeBtn.className = 'hud-btn info-card-close-btn';
    this.closeBtn.dataset.action = 'info-card-close';
    this.closeBtn.textContent = '×';
    this.closeBtn.addEventListener('click', () => {
      this.onClose();
    });

    actions.append(this.followBtn, this.closeBtn);
    header.append(heading, actions);

    // Classification and ecological badges.
    const badges = document.createElement('div');
    badges.className = 'info-card-badges';

    this.primaryBadgeEl = document.createElement('span');
    this.primaryBadgeEl.className = 'info-card-badge info-card-badge-primary';

    this.secondaryBadgeEl = document.createElement('span');
    this.secondaryBadgeEl.className = 'info-card-badge info-card-badge-secondary';

    this.familyStatusEl = document.createElement('span');
    this.familyStatusEl.className = 'info-card-badge info-card-family-status';
    this.familyStatusEl.dataset.variant = 'family';
    this.familyStatusEl.hidden = true;
    if (this.familyStatusEl.style) {
      this.familyStatusEl.style.background = 'rgba(244, 213, 141, 0.16)';
      this.familyStatusEl.style.borderColor = 'rgba(244, 213, 141, 0.45)';
      this.familyStatusEl.style.color = '#f4d58d';
    }

    badges.append(this.primaryBadgeEl, this.secondaryBadgeEl, this.familyStatusEl);

    // Metadata key-value grid (3 slots used for plants, 4 for animals).
    const meta = document.createElement('dl');
    meta.className = 'info-card-meta';
    this.metaEls = [
      createMetaItem(),
      createMetaItem(),
      createMetaItem(),
      createMetaItem(),
    ];
    for (const pair of this.metaEls) {
      meta.appendChild(pair.item);
    }

    // Physiological / health bars.
    const bars = document.createElement('div');
    bars.className = 'info-card-bars';
    this.hungerBar = createBarRow('hunger');
    this.thirstBar = createBarRow('thirst');
    this.energyBar = createBarRow('energy');
    this.healthBar = createBarRow('health');
    bars.append(
      this.hungerBar.row,
      this.thirstBar.row,
      this.energyBar.row,
      this.healthBar.row,
    );

    // Localized educational description.
    this.descriptionEl = document.createElement('p');
    this.descriptionEl.className = 'info-card-description';

    this.root.append(header, badges, meta, bars, this.descriptionEl);
    this.container.appendChild(this.root);

    this.unsubscribeI18n = this.i18n.onChange(() => {
      this.render();
    });

    this.render();
  }

  /**
   * Updates the displayed entity snapshot, or hides the card when null.
   */
  setData(data: InfoCardData | null): void {
    if (this.disposed) {
      return;
    }
    this.data = data;
    this.render();
  }

  /**
   * Returns the currently displayed entity snapshot, if any.
   */
  getData(): InfoCardData | null {
    return this.data;
  }

  /**
   * Hides or restores the card with the rest of the HUD chrome without clearing selection.
   */
  setUiHidden(hidden: boolean): void {
    if (this.disposed) {
      return;
    }
    this.uiHidden = hidden;
    this.syncVisibility();
  }

  /**
   * Detaches event listeners and removes the card element from the DOM.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribeI18n();
    this.root.remove();
  }

  private syncVisibility(): void {
    this.root.hidden = this.data === null || this.uiHidden;
  }

  private render(): void {
    const closeLabel = this.i18n.t('infoCard.close');
    this.closeBtn.setAttribute('aria-label', closeLabel);
    this.closeBtn.title = closeLabel;
    this.followBtn.textContent = this.i18n.t('infoCard.followAction');
    this.scientificEl.title = this.i18n.t('infoCard.scientificName');

    this.hungerBar.label.textContent = this.i18n.t('follow.hunger');
    this.thirstBar.label.textContent = this.i18n.t('follow.thirst');
    this.energyBar.label.textContent = this.i18n.t('follow.energy');

    this.syncVisibility();
    if (!this.data) {
      return;
    }

    const localizedName = this.i18n.t(this.data.nameKey);
    this.root.dataset.kind = this.data.kind;
    this.root.setAttribute('aria-label', localizedName);
    this.titleEl.textContent = localizedName;
    this.scientificEl.textContent = this.data.scientificName;
    this.descriptionEl.textContent = this.i18n.t(this.data.descriptionKey);

    if (this.data.kind === 'plant') {
      this.renderPlant(this.data);
    } else {
      this.renderAnimal(this.data);
    }
  }

  private renderPlant(data: PlantInfoCardData): void {
    this.followBtn.hidden = true;

    this.primaryBadgeEl.textContent = this.i18n.t('infoCard.plantBadge');
    this.primaryBadgeEl.dataset.variant = 'plant';

    this.secondaryBadgeEl.textContent = this.i18n.t(
      `infoCard.layer.${data.canopyLayer}`,
    );
    this.secondaryBadgeEl.dataset.variant = `layer-${data.canopyLayer}`;
    this.familyStatusEl.textContent = '';
    this.familyStatusEl.hidden = true;

    this.setMeta(
      0,
      this.i18n.t('infoCard.lifeStage'),
      this.i18n.t(`infoCard.plantStage.${data.stage}`),
    );
    this.setMeta(
      1,
      this.i18n.t('infoCard.height'),
      this.formatMeters(data.heightMeters),
    );
    this.setMeta(
      2,
      this.i18n.t('infoCard.dispersal'),
      this.i18n.t(`infoCard.dispersal.${data.dispersalMode}`),
    );
    this.metaEls[3].item.hidden = true;

    this.hungerBar.row.hidden = true;
    this.thirstBar.row.hidden = true;
    this.energyBar.row.hidden = true;
    this.healthBar.row.hidden = false;
    this.healthBar.label.textContent = this.i18n.t('infoCard.health');
    updateBar(this.healthBar, data.health, false, this.i18n);
  }

  private renderAnimal(data: AnimalInfoCardData): void {
    this.followBtn.hidden = this.onFollowAnimal === undefined;

    if (!data.isDinosaur && data.locomotion === 'flying') {
      this.primaryBadgeEl.textContent = this.i18n.t(
        'infoCard.flyingReptileBadge',
      );
      this.primaryBadgeEl.dataset.variant = 'flying-reptile';
    } else if (!data.isDinosaur) {
      this.primaryBadgeEl.textContent = this.i18n.t(
        'infoCard.nonDinosaurBadge',
      );
      this.primaryBadgeEl.dataset.variant = 'non-dinosaur';
    } else {
      this.primaryBadgeEl.textContent = this.i18n.t('infoCard.dinosaurBadge');
      this.primaryBadgeEl.dataset.variant = 'dinosaur';
    }

    this.secondaryBadgeEl.textContent = this.i18n.t(`infoCard.diet.${data.diet}`);
    this.secondaryBadgeEl.dataset.variant = `diet-${data.diet}`;

    const rawFamilyStatus = (
      data as AnimalInfoCardData & { familyStatus?: string }
    ).familyStatus;
    const familyStatus =
      typeof rawFamilyStatus === 'string' ? rawFamilyStatus.trim() : '';
    if (familyStatus.length > 0) {
      this.familyStatusEl.textContent = this.i18n.t(familyStatus);
      this.familyStatusEl.hidden = false;
    } else {
      this.familyStatusEl.textContent = '';
      this.familyStatusEl.hidden = true;
    }

    this.setMeta(
      0,
      this.i18n.t('infoCard.lifeStage'),
      this.i18n.t(`ageStage.${data.ageStage}`),
    );
    this.setMeta(
      1,
      this.i18n.t('infoCard.state'),
      this.i18n.t(data.activityKey ?? `faunaState.${data.state}`),
    );
    this.setMeta(
      2,
      this.i18n.t('infoCard.length'),
      this.formatMeters(data.bodyLengthM),
    );
    this.setMeta(
      3,
      this.i18n.t('infoCard.height'),
      this.formatMeters(data.bodyHeightM),
    );

    this.hungerBar.row.hidden = false;
    this.thirstBar.row.hidden = false;
    this.energyBar.row.hidden = false;
    this.healthBar.row.hidden = false;
    this.healthBar.label.textContent = this.i18n.t('follow.health');

    updateBar(this.hungerBar, data.hunger, true, this.i18n);
    updateBar(this.thirstBar, data.thirst, true, this.i18n);
    updateBar(this.energyBar, data.energy, false, this.i18n);
    updateBar(this.healthBar, data.health, false, this.i18n);
  }

  private setMeta(index: 0 | 1 | 2 | 3, label: string, value: string): void {
    const pair = this.metaEls[index];
    pair.item.hidden = false;
    pair.term.textContent = label;
    pair.detail.textContent = value;
  }

  private formatMeters(value: number): string {
    const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
    const formatted = safe < 1 ? safe.toFixed(2) : safe.toFixed(1);
    return this.i18n.t('infoCard.metersFormat', { value: formatted });
  }
}

function createMetaItem(): MetaElements {
  const item = document.createElement('div');
  item.className = 'info-card-meta-item';

  const term = document.createElement('dt');
  term.className = 'info-card-meta-label';

  const detail = document.createElement('dd');
  detail.className = 'info-card-meta-value';

  item.append(term, detail);
  return { item, term, detail };
}

function createBarRow(stat: string): BarElements {
  const row = document.createElement('div');
  row.className = 'info-card-bar-row';
  row.dataset.stat = stat;

  const label = document.createElement('span');
  label.className = 'info-card-bar-label';

  const track = document.createElement('div');
  track.className = 'info-card-bar-track';

  const fill = document.createElement('div');
  fill.className = 'info-card-bar-fill';
  track.appendChild(fill);

  const value = document.createElement('span');
  value.className = 'info-card-bar-value';

  row.append(label, track, value);
  return { row, label, fill, value };
}

function updateBar(
  bar: BarElements,
  rawValue: number,
  highIsUrgent: boolean,
  i18n: I18n,
): void {
  const clamped = Number.isFinite(rawValue)
    ? Math.max(0, Math.min(1, rawValue))
    : 0;
  const percent = Math.round(clamped * 100);
  bar.fill.style.width = `${percent}%`;
  bar.value.textContent = i18n.t('debug.percent', { value: percent });

  if (highIsUrgent) {
    bar.fill.dataset.tone =
      clamped >= 0.7 ? 'alert' : clamped >= 0.4 ? 'warn' : 'ok';
  } else {
    bar.fill.dataset.tone =
      clamped <= 0.3 ? 'alert' : clamped <= 0.6 ? 'warn' : 'ok';
  }
}
