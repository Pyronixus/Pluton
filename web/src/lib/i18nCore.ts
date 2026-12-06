/** Pure i18n logic (no DOM, no React): detection, lookup, interpolation, plurals. */
export const LOCALES = ['en', 'fr', 'es', 'de', 'it', 'pt'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

/** Language names in their own language (never translated). */
export const LOCALE_NAMES: Record<Locale, string> = {
  en: 'English',
  fr: 'Français',
  es: 'Español',
  de: 'Deutsch',
  it: 'Italiano',
  pt: 'Português',
};

export const isLocale = (v: unknown): v is Locale => typeof v === 'string' && (LOCALES as readonly string[]).includes(v);

/**
 * Locale to use: the user's explicit choice, else the first browser/system language we
 * support (`fr-CA` → `fr`), else English.
 */
export function detectLocale(stored: string | null | undefined, languages: readonly string[] = []): Locale {
  if (isLocale(stored)) return stored;
  for (const lang of languages) {
    const primary = lang.toLowerCase().split(/[-_]/)[0];
    if (isLocale(primary)) return primary;
  }
  return DEFAULT_LOCALE;
}

export type Params = Record<string, string | number>;
export type Catalog = Record<string, string>;

function pluralize(locale: Locale, text: string, params: Params): string {
  // {count, plural, one {# note} other {# notes}}  (`#` = the number)
  return text.replace(/\{(\w+),\s*plural,\s*((?:[=\w]+\s*\{[^{}]*\}\s*)+)\}/g, (_m, name: string, body: string) => {
    const n = Number(params[name] ?? 0);
    const forms = new Map<string, string>();
    for (const m of body.matchAll(/([=\w]+)\s*\{([^{}]*)\}/g)) forms.set(m[1], m[2]);
    const category = new Intl.PluralRules(locale).select(n);
    const chosen = forms.get(`=${n}`) ?? forms.get(category) ?? forms.get('other') ?? '';
    return chosen.replace(/#/g, new Intl.NumberFormat(locale).format(n));
  });
}

export function format(locale: Locale, template: string, params?: Params): string {
  if (!params) return template;
  const withPlurals = pluralize(locale, template, params);
  return withPlurals.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m));
}

/** Build a translator. Missing keys fall back to English, then to the key itself. */
export function createTranslator(catalogs: Record<Locale, Catalog>, locale: Locale) {
  return (key: string, params?: Params): string => {
    const template = catalogs[locale]?.[key] ?? catalogs[DEFAULT_LOCALE]?.[key] ?? key;
    return format(locale, template, params);
  };
}
