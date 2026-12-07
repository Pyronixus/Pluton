import { describe, expect, it } from 'vitest';
import { formatEntry } from './quickCapture';

describe('formatEntry', () => {
  const now = new Date(2026, 11, 7, 9, 4);

  it('keeps multiline Markdown as one timestamped list item', () => {
    expect(formatEntry('First line\nsecond line\n\n- nested item', now)).toBe(
      '- 09:04 First line\n  second line\n\n  - nested item',
    );
  });

  it('adds an optional wikilink to the source note', () => {
    expect(formatEntry('Remember this', now, 'Projects/Plan.markdown')).toBe(
      '- 09:04 Remember this\n  ↳ [[Projects/Plan]]',
    );
  });
});
