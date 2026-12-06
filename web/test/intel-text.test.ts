import { describe, expect, it } from 'vitest';
import type { HealthCode, HealthIssue, SuggestionReason } from '@pluton/nova-core';
import { createTranslator, LOCALES } from '../src/lib/i18nCore';
import { en } from '../src/lib/locales/en';
import { de } from '../src/lib/locales/de';
import { es } from '../src/lib/locales/es';
import { fr } from '../src/lib/locales/fr';
import { it as itL } from '../src/lib/locales/it';
import { pt } from '../src/lib/locales/pt';
import { aiErrorText, issueText, reasonText } from '../src/lib/intelText';

const cats = { en, fr, es, de, it: itL, pt } as const;
const CODES: HealthCode[] = ['orphan-note', 'broken-link', 'unresolved-relation', 'self-relation', 'relation-cycle', 'relation-contradiction', 'duplicate-title', 'duplicate-alias', 'probable-duplicate', 'empty-note', 'untitled-note', 'oversized-note', 'no-headings', 'tag-variants', 'property-type-mismatch', 'invalid-frontmatter', 'stale-note', 'stale-status'];
const params = { target: 'T', key: 'k', type: 'x', a: 'a', b: 'b', title: 'T', alias: 'al', similarity: 91, words: 2000, tags: ['a', 'b'], expected: 'text', message: 'm', days: 400, status: 'draft' };
const REASONS: SuggestionReason[] = [
  { code: 'shared-terms', terms: ['qubit'], similarity: 0.5 },
  { code: 'common-neighbours', via: ['A.md'] },
  { code: 'shared-tags', tags: ['x'] },
  { code: 'shared-property', key: 'project', value: 'Zeus' },
  { code: 'shares-relation', type: 'parent', via: 'Root.md' },
  { code: 'mentions-title' },
  { code: 'semantic', similarity: 0.7 },
  { code: 'context', via: 'Ctx.md' },
  { code: 'forgotten', days: 200 },
  { code: 'orphan' },
  { code: 'neglected-hub', backlinks: 3, days: 90 },
];

describe('Orbit / health / AI texts are translated in every language', () => {
  for (const l of LOCALES) {
    const tr = createTranslator(cats, l);
    it(`${l}: every health issue and suggestion reason renders without leftover placeholders`, () => {
      for (const code of CODES) {
        const i: HealthIssue = { id: 'x', category: 'links', code, severity: 'info', path: 'A.md', related: ['B.md', 'C.md'], params };
        const text = issueText(tr as never, i);
        expect(text, `${l}:${code}`).toBeTruthy();
        expect(text, `${l}:${code}`).not.toMatch(/\{|plural|health\.i\./);
      }
      for (const r of REASONS) {
        const text = reasonText(tr as never, r);
        expect(text, `${l}:${r.code}`).not.toMatch(/\{|plural|reason\./);
      }
      for (const c of ['disabled', 'feature-not-allowed', 'provider-disabled', 'not-configured', 'consent-required', 'unavailable', 'timeout', 'bad-response']) {
        expect(aiErrorText(tr as never, { code: c }), `${l}:${c}`).not.toMatch(/^ai\.err/);
      }
    });
  }
  it('plural forms of days read naturally (1 vs many)', () => {
    const tr = createTranslator(cats, 'fr');
    expect(reasonText(tr as never, { code: 'forgotten', days: 1 })).toContain('1 jour');
    expect(reasonText(tr as never, { code: 'forgotten', days: 5 })).toContain('5 jours');
  });
});
