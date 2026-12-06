import { describe, expect, it } from 'vitest';
import { addRelatedLink, addRelation, addTag, appendText, parseNote, removeTag, setProperty } from '../src/index';

const ok = (r: { ok: boolean }) => r as { ok: true; content: string; changed: boolean };

describe('edit transforms', () => {
  it('addRelatedLink is idempotent and creates the section', () => {
    const a = addRelatedLink('Hello', 'X');
    expect(a).toBe('Hello\n\n## Related\n- [[X]]\n');
    expect(addRelatedLink(a, 'X')).toBe(a);
    expect(addRelatedLink(a, 'Y')).toContain('- [[X]]\n- [[Y]]');
  });
  it('addTag creates frontmatter, keeps other keys and comments, is idempotent', () => {
    const a = ok(addTag('# T\nbody', 'idea'));
    expect(a.content).toBe('---\ntags: [idea]\n---\n# T\nbody');
    const b = ok(addTag('---\n# keep me\ntitle: A\ntags: [x]\n---\nbody', '#idea'));
    expect(b.content).toBe('---\n# keep me\ntitle: A\ntags: [x, idea]\n---\nbody');
    expect(parseNote('a.md', b.content).tags).toEqual(['x', 'idea']);
    expect(ok(addTag(b.content, 'idea')).changed).toBe(false);
    expect(ok(addTag('inline #idea here', 'idea')).changed).toBe(false);
  });
  it('addTag handles string tags and CRLF', () => {
    expect(ok(addTag('---\ntags: a b\n---\nx', 'c')).content).toContain('tags: [a, b, c]');
    expect(ok(addTag('---\r\ntitle: A\r\n---\r\nx', 'c')).content).toBe('---\r\ntitle: A\r\ntags: [c]\r\n---\r\nx');
  });
  it('removeTag removes from frontmatter only; inline tags are refused', () => {
    expect(ok(removeTag('---\ntags: [a, b]\n---\nx', 'a')).content).toBe('---\ntags: [b]\n---\nx');
    expect(ok(removeTag('---\ntags: [a]\n---\nx', 'a')).content).not.toContain('tags');
    expect(removeTag('text #inline', 'inline')).toEqual({ ok: false, reason: 'inline-tag' });
    expect(ok(removeTag('x', 'nope')).changed).toBe(false);
  });
  it('setProperty keeps existing values unless overwrite', () => {
    expect(ok(setProperty('x', 'status', 'draft')).content).toBe('---\nstatus: draft\n---\nx');
    expect(ok(setProperty('---\nstatus: done\n---\nx', 'status', 'draft')).changed).toBe(false);
    expect(ok(setProperty('---\nstatus: done\n---\nx', 'status', 'draft', { overwrite: true })).content).toContain('status: draft');
    expect(setProperty('x', 'bad:key', '1')).toEqual({ ok: false, reason: 'invalid-input' });
  });
  it('addRelation writes quoted wikilinks the parser understands; several become a list', () => {
    const a = ok(addRelation('x', 'parent', 'Root'));
    expect(a.content).toContain('parent: "[[Root]]"');
    expect(parseNote('a.md', a.content).relations).toEqual([{ type: 'parent', target: 'Root', key: 'parent' }]);
    expect(parseNote('a.md', a.content).diagnostics).toEqual([]);
    const b = ok(addRelation(a.content, 'parent', 'Other'));
    expect(parseNote('a.md', b.content).relations.map((r) => r.target)).toEqual(['Root', 'Other']);
    expect(ok(addRelation(b.content, 'parent', 'Root')).changed).toBe(false);
  });
  it('refuses to touch invalid frontmatter', () => {
    expect(addTag('---\n: : [\n---\nx', 'a')).toEqual({ ok: false, reason: 'frontmatter-invalid' });
  });
  it('appendText', () => {
    expect(ok(appendText('a', 'b')).content).toBe('a\n\nb\n');
    expect(ok(appendText('a\n\nb\n', 'b')).changed).toBe(false);
  });
});
