import { create } from 'zustand';
import { createTranslator, detectLocale, isLocale, type Catalog, type Locale, type Params } from './i18nCore';
import { legacyDictionaries } from './legacyDictionary';
import { de } from './locales/de';
import { en, type MessageKey } from './locales/en';
import { es } from './locales/es';
import { fr } from './locales/fr';
import { it } from './locales/it';
import { pt } from './locales/pt';

export { LOCALES, LOCALE_NAMES, type Locale } from './i18nCore';
export type { MessageKey };

const STORAGE_KEY = 'pluton-locale';
const catalogs: Record<Locale, Catalog> = { en, fr, es, de, it, pt };

/** The user's explicit choice, or null when following the system language. */
export function getStoredLocale(): Locale | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isLocale(v) ? v : null;
  } catch {
    return null;
  }
}

function currentLocale(): Locale {
  return detectLocale(getStoredLocale(), typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : []);
}

const useLocaleStore = create<{ locale: Locale }>(() => ({ locale: currentLocale() }));

export const getLocale = (): Locale => useLocaleStore.getState().locale;

/** Change language (`null` = automatic). The choice is persisted; every `useT()` consumer re-renders. */
export function setLocale(locale: Locale | null): void {
  try {
    if (locale) localStorage.setItem(STORAGE_KEY, locale);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable: the choice lasts for this session only */
  }
  const effective = locale ?? currentLocale();
  document.documentElement.lang = effective;
  useLocaleStore.setState({ locale: effective });
  window.dispatchEvent(new Event('pluton-locale-change'));
}

/** Translate outside React (notifications, handlers). */
export function t(key: MessageKey, params?: Params): string {
  return createTranslator(catalogs, getLocale())(key, params);
}

/** Translate in components; re-renders when the language changes. */
export function useT(): (key: MessageKey, params?: Params) => string {
  const locale = useLocaleStore((s) => s.locale);
  return (key, params) => createTranslator(catalogs, locale)(key, params);
}

export function useLocale(): Locale {
  return useLocaleStore((s) => s.locale);
}

// ---- legacy bridge ------------------------------------------------------
// Screens not yet migrated to t() still use English literals; this pass translates them
// from the legacy dictionary. It is removed once every string goes through t().
export function translate(value: string, locale: Locale = getLocale()): string {
  return legacyDictionaries[locale]?.[value] || value;
}

export function installTranslations(): void {
  document.documentElement.lang = getLocale();
  const apply = () => {
    const locale = getLocale();
    document.documentElement.lang = locale;
    if (locale === 'en') return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const node of nodes) {
      const raw = node.nodeValue || '';
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const translated = translate(trimmed, locale);
      if (translated !== trimmed) node.nodeValue = raw.replace(trimmed, translated);
    }
    document.querySelectorAll<HTMLElement>('[placeholder],[title],[aria-label]').forEach((el) => {
      for (const attr of ['placeholder', 'title', 'aria-label']) {
        const v = el.getAttribute(attr);
        if (v) el.setAttribute(attr, translate(v, locale));
      }
    });
  };
  new MutationObserver(apply).observe(document.body, { childList: true, subtree: true, characterData: true });
  window.addEventListener('pluton-locale-change', apply);
  apply();
}

