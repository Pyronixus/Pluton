import type { HealthIssue, SuggestionReason } from '@pluton/nova-core';
import type { MessageKey } from './i18n';
import type { Params } from './i18nCore';

type T = (key: MessageKey, params?: Params) => string;
const MD = /\.(md|markdown)$/i;
export const noteName = (p: string) => p.split('/').pop()?.replace(MD, '') ?? p;

export function reasonText(tr: T, r: SuggestionReason): string {
  switch (r.code) {
    case 'shared-terms': return tr('reason.sharedTerms', { terms: r.terms.join(', '), similarity: Math.round(r.similarity * 100) });
    case 'common-neighbours': return tr('reason.commonNeighbours', { via: r.via.map(noteName).join(', ') });
    case 'shared-tags': return tr('reason.sharedTags', { tags: r.tags.map((t) => `#${t}`).join(' ') });
    case 'shared-property': return tr('reason.sharedProperty', { key: r.key, value: r.value });
    case 'shares-relation': return tr('reason.sharesRelation', { type: r.type, via: noteName(r.via) });
    case 'mentions-title': return tr('reason.mentions');
    case 'semantic': return tr('reason.semantic', { similarity: Math.round(r.similarity * 100) });
    case 'context': return tr('reason.context', { via: noteName(r.via) });
    case 'forgotten': return tr('reason.forgotten', { days: r.days });
    case 'orphan': return tr('reason.orphan');
    case 'neglected-hub': return tr('reason.neglectedHub', { backlinks: r.backlinks, days: r.days });
  }
}

export function issueText(tr: T, i: HealthIssue): string {
  const p = i.params ?? {};
  const other = i.related?.[0] ? noteName(i.related[0]) : '';
  const notes = (i.related ?? []).map(noteName).join(' → ');
  const flat: Params = {};
  for (const [k, v] of Object.entries(p)) flat[k] = Array.isArray(v) ? v.join(', ') : v;
  return tr(`health.i.${i.code}` as MessageKey, { ...flat, other, notes });
}

/** Translate an AI/provider failure (server error code) into a user message. */
export function aiErrorText(tr: T, e: unknown): string {
  const code = (e as { code?: string })?.code;
  const key = `ai.err.${code}` as MessageKey;
  return code && code.length < 30 && key ? tr(key) : (e as Error)?.message ?? '';
}
