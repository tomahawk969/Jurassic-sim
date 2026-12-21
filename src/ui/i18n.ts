import enMessages from '../data/locales/en.json';
import loMessages from '../data/locales/lo.json';
import thMessages from '../data/locales/th.json';
import type { LocaleCode } from '../data/types';

export const LOCALE_STORAGE_KEY = 'dino-sim-locale';

export const SUPPORTED_LOCALES: readonly LocaleCode[] = ['en', 'th', 'lo'];

type TranslationDictionary = Record<string, string>;

const LOCALES: Record<LocaleCode, TranslationDictionary> = {
  en: enMessages,
  th: thMessages,
  lo: loMessages,
};

/**
 * Runtime localization service supporting instant EN/TH/LO switching,
 * localStorage persistence, and automatic document metadata synchronization.
 */
export class I18n {
  private locale: LocaleCode;
  private readonly listeners = new Set<(locale: LocaleCode) => void>();

  constructor(initialLocale?: LocaleCode) {
    this.locale = initialLocale ?? loadStoredLocale() ?? 'en';
    this.syncDocumentMetadata();
  }

  getLocale(): LocaleCode {
    return this.locale;
  }

  setLocale(locale: LocaleCode): void {
    if (!isSupportedLocale(locale)) {
      return;
    }
    if (this.locale === locale) {
      this.syncDocumentMetadata();
      return;
    }
    this.locale = locale;
    saveStoredLocale(locale);
    this.syncDocumentMetadata();
    for (const listener of this.listeners) {
      listener(locale);
    }
  }

  onChange(cb: (locale: LocaleCode) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  t(key: string, params?: Record<string, string | number>): string {
    const activeDict = LOCALES[this.locale];
    const template = activeDict[key] ?? LOCALES.en[key] ?? key;

    if (!params) {
      return template;
    }

    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, paramKey: string) => {
      if (Object.prototype.hasOwnProperty.call(params, paramKey)) {
        return String(params[paramKey]);
      }
      return match;
    });
  }

  private syncDocumentMetadata(): void {
    if (typeof document === 'undefined') {
      return;
    }
    document.documentElement.lang = this.locale;
    document.title = this.t('app.title');
  }
}

function isSupportedLocale(value: string | null): value is LocaleCode {
  return value === 'en' || value === 'th' || value === 'lo';
}

export function loadStoredLocale(): LocaleCode | null {
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isSupportedLocale(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
  return null;
}

function saveStoredLocale(locale: LocaleCode): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}
