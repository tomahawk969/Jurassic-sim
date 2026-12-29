import type { I18n } from './i18n';

const WELCOME_STORAGE_KEY = 'dino-sim-welcome-dismissed';

function readWelcomeDismissed(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(WELCOME_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeWelcomeDismissed(dismissed: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (dismissed) {
        window.localStorage.setItem(WELCOME_STORAGE_KEY, '1');
      } else {
        window.localStorage.removeItem(WELCOME_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage errors in private/restricted browsers.
  }
}

/**
 * Fullscreen staged loading veil displayed while building terrain, forest, and wildlife.
 */
export class LoadingOverlayController {
  private readonly root: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly statusEl: HTMLDivElement;
  private readonly progressFillEl: HTMLDivElement;
  private hideTimerId: number | null = null;

  constructor(mount: HTMLElement, i18n: I18n) {
    this.root = document.createElement('div');
    this.root.className = 'loading-overlay';
    this.root.setAttribute('role', 'status');
    this.root.setAttribute('aria-live', 'polite');

    const card = document.createElement('div');
    card.className = 'loading-card glass-panel';

    this.titleEl = document.createElement('div');
    this.titleEl.className = 'loading-title';
    this.titleEl.textContent = i18n.t('app.title');

    this.statusEl = document.createElement('div');
    this.statusEl.className = 'loading-status';
    this.statusEl.textContent = i18n.t('loading.terrain');

    const track = document.createElement('div');
    track.className = 'loading-progress-track';
    this.progressFillEl = document.createElement('div');
    this.progressFillEl.className = 'loading-progress-fill';
    this.progressFillEl.style.width = '12%';
    track.appendChild(this.progressFillEl);

    card.append(this.titleEl, this.statusEl, track);
    this.root.appendChild(card);
    mount.appendChild(this.root);
  }

  setProgress(message: string, fraction: number): void {
    const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
    this.statusEl.textContent = message;
    this.progressFillEl.style.width = `${pct}%`;
  }

  hide(): void {
    this.root.dataset.closing = 'true';
    if (this.hideTimerId !== null) {
      window.clearTimeout(this.hideTimerId);
    }
    this.hideTimerId = window.setTimeout(() => {
      this.hideTimerId = null;
      this.root.remove();
    }, 320);
  }

  dispose(): void {
    if (this.hideTimerId !== null) {
      window.clearTimeout(this.hideTimerId);
      this.hideTimerId = null;
    }
    this.root.remove();
  }
}

/**
 * Compact, dismissible welcome card summarizing controls for first-time visitors.
 */
export class WelcomeCardController {
  private readonly i18n: I18n;
  private readonly root: HTMLDivElement;
  private readonly cardEl: HTMLDivElement;
  private readonly titleEl: HTMLHeadingElement;
  private readonly subtitleEl: HTMLParagraphElement;
  private readonly ctrlListEl: HTMLUListElement;
  private readonly dontShowInput: HTMLInputElement;
  private readonly dontShowTextEl: HTMLSpanElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly onStart: () => void;
  private readonly unsubscribeI18n: () => void;
  private isTouchDevice: boolean;

  constructor(
    mount: HTMLElement,
    options: {
      i18n: I18n;
      isTouchDevice: boolean;
      onStart: () => void;
    },
  ) {
    this.i18n = options.i18n;
    this.isTouchDevice = options.isTouchDevice;
    this.onStart = options.onStart;

    this.root = document.createElement('div');
    this.root.className = 'welcome-overlay';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.hidden = true;

    const card = document.createElement('div');
    card.className = 'welcome-card glass-panel';
    card.tabIndex = -1;
    this.cardEl = card;

    this.titleEl = document.createElement('h2');
    this.titleEl.className = 'welcome-title';

    this.subtitleEl = document.createElement('p');
    this.subtitleEl.className = 'welcome-subtitle';

    this.ctrlListEl = document.createElement('ul');
    this.ctrlListEl.className = 'welcome-controls';

    const footer = document.createElement('div');
    footer.className = 'welcome-footer';

    const dontShowLabel = document.createElement('label');
    dontShowLabel.className = 'welcome-dont-show';
    this.dontShowInput = document.createElement('input');
    this.dontShowInput.type = 'checkbox';
    this.dontShowInput.checked = readWelcomeDismissed();
    this.dontShowTextEl = document.createElement('span');
    dontShowLabel.append(this.dontShowInput, this.dontShowTextEl);

    this.startBtn = document.createElement('button');
    this.startBtn.type = 'button';
    this.startBtn.className = 'hud-btn welcome-start-btn';
    this.startBtn.addEventListener('click', () => {
      writeWelcomeDismissed(this.dontShowInput.checked);
      this.hide();
      this.onStart();
    });

    footer.append(dontShowLabel, this.startBtn);
    card.append(this.titleEl, this.subtitleEl, this.ctrlListEl, footer);
    this.root.appendChild(card);
    mount.appendChild(this.root);

    this.unsubscribeI18n = this.i18n.onChange(() => {
      this.refreshText();
    });
    this.refreshText();
  }

  shouldShowOnLaunch(): boolean {
    return !readWelcomeDismissed();
  }

  show(): void {
    this.dontShowInput.checked = readWelcomeDismissed();
    this.refreshText();
    this.root.hidden = false;
    // Focus dialog container (not the button directly) so mouse/initial launch never shows a caret or double focus ring.
    this.cardEl.focus({ preventScroll: true });
  }

  hide(): void {
    this.root.hidden = true;
  }

  isVisible(): boolean {
    return !this.root.hidden;
  }

  setTouchDevice(isTouch: boolean): void {
    if (this.isTouchDevice !== isTouch) {
      this.isTouchDevice = isTouch;
      this.refreshText();
    }
  }

  dispose(): void {
    this.unsubscribeI18n();
    this.root.remove();
  }

  private refreshText(): void {
    const t = (key: string) => this.i18n.t(key);
    this.titleEl.textContent = t('welcome.title');
    this.subtitleEl.textContent = t('welcome.subtitle');
    this.dontShowTextEl.textContent = t('welcome.dontShow');
    this.startBtn.textContent = t('welcome.start');

    const keys = this.isTouchDevice
      ? ['welcome.ctrlTouch1', 'welcome.ctrlTouch2', 'welcome.ctrlTouch3']
      : ['welcome.ctrlDesktop1', 'welcome.ctrlDesktop2', 'welcome.ctrlDesktop3'];

    this.ctrlListEl.textContent = '';
    for (const key of keys) {
      const li = document.createElement('li');
      li.textContent = t(key);
      this.ctrlListEl.appendChild(li);
    }
  }
}
