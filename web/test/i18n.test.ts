import { describe, expect, it } from 'vitest';
import { LOCALES, createTranslator, detectLocale, format, isLocale, type Locale } from '../src/lib/i18nCore';
import { en } from '../src/lib/locales/en';
import { fr } from '../src/lib/locales/fr';
import { es } from '../src/lib/locales/es';
import { de } from '../src/lib/locales/de';
import { it as itLocale } from '../src/lib/locales/it';
import { pt } from '../src/lib/locales/pt';

const catalogs: Record<Locale, Record<string, string>> = { en, fr, es, de, it: itLocale, pt };

describe('detectLocale', () => {
  it('uses the stored choice first', () => {
    expect(detectLocale('de', ['fr-FR'])).toBe('de');
  });
  it('falls back to the first supported browser language, by primary subtag', () => {
    expect(detectLocale(null, ['fr-CA', 'en-US'])).toBe('fr');
    expect(detectLocale(undefined, ['ja-JP', 'pt-BR'])).toBe('pt');
    expect(detectLocale('', ['es_MX'])).toBe('es');
    expect(detectLocale(null, ['IT'])).toBe('it');
  });
  it('defaults to English for unsupported or missing languages', () => {
    expect(detectLocale(null, ['ja', 'zh-CN'])).toBe('en');
    expect(detectLocale(null, [])).toBe('en');
    expect(detectLocale('xx', [])).toBe('en');
  });
  it('isLocale accepts exactly the supported locales', () => {
    for (const l of LOCALES) expect(isLocale(l)).toBe(true);
    expect(isLocale('fr-FR')).toBe(false);
    expect(isLocale(null)).toBe(false);
  });
});

describe('format', () => {
  it('interpolates and leaves unknown placeholders untouched', () => {
    expect(format('en', 'Hi {name}, {x}', { name: 'Ada' })).toBe('Hi Ada, {x}');
    expect(format('en', 'no params')).toBe('no params');
  });
  it('handles plurals per language rules, with # as the number', () => {
    const tpl = '{count, plural, one {# note} other {# notes}}';
    expect(format('en', tpl, { count: 1 })).toBe('1 note');
    expect(format('en', tpl, { count: 0 })).toBe('0 notes');
    expect(format('en', tpl, { count: 1234 })).toBe('1,234 notes');
    expect(format('fr', tpl, { count: 0 })).toBe('0 note'); // French: 0 and 1 are "one"
    expect(format('fr', tpl, { count: 2 })).toBe('2 notes');
  });
  it('supports exact =N forms', () => {
    expect(format('en', '{n, plural, =0 {none} one {# item} other {# items}}', { n: 0 })).toBe('none');
  });
});

describe('createTranslator', () => {
  it('falls back to English, then to the key', () => {
    const t = createTranslator({ ...catalogs, de: { only: 'nur de' } } as any, 'de');
    expect(t('only')).toBe('nur de');
    expect(t('rel.tab')).toBe('Relations'); // English fallback
    expect(t('does.not.exist')).toBe('does.not.exist');
  });
  it('translates real keys in every language', () => {
    expect(createTranslator(catalogs, 'fr')('table.title')).toBe('Tableau');
    expect(createTranslator(catalogs, 'de')('table.count', { count: 2 })).toBe('2 Notizen');
    expect(createTranslator(catalogs, 'es')('table.count', { count: 1 })).toBe('1 nota');
  });
});

describe('catalog completeness (every locale must fully cover the English source)', () => {
  const keys = Object.keys(en);
  const placeholders = (s: string) => [...s.matchAll(/\{(\w+)(?:,|\})/g)].map((m) => m[1]).sort().join(',');
  for (const l of LOCALES.filter((x) => x !== 'en')) {
    it(`${l}: same keys, none empty`, () => {
      expect(Object.keys(catalogs[l]).sort()).toEqual([...keys].sort());
      for (const k of keys) expect(catalogs[l][k].trim(), `${l}:${k}`).not.toBe('');
    });
    it(`${l}: same placeholders as English`, () => {
      for (const k of keys) expect(placeholders(catalogs[l][k]), `${l}:${k}`).toBe(placeholders((en as any)[k]));
    });
  }
  it('plural templates are well-formed in every language', () => {
    for (const l of LOCALES) {
      for (const [k, v] of Object.entries(catalogs[l])) {
        if (v.includes('plural')) expect(format(l, v, { count: 3, shown: 1, total: 2, title: 'T', depth: 2, days: 3, backlinks: 4 }), `${l}:${k}`).not.toMatch(/plural|\{/);
      }
    }
  });
});
