import { describe, expect, it } from 'vitest';
import { maskCode, parseFrontmatter, parseNote } from '../src/index';

describe('maskCode', () => {
  it('blanks fenced and inline code but keeps length and newlines', () => {
    const src = 'a `#x` b\n```js\n[[In Code]] #t\n```\nafter #real';
    const m = maskCode(src);
    expect(m.length).toBe(src.length);
    expect(m.split('\n').length).toBe(src.split('\n').length);
    expect(m).not.toContain('In Code');
    expect(m).not.toContain('#x');
    expect(m).toContain('#real');
  });
  it('supports ~~~ fences and longer closing fences', () => {
    const m = maskCode('~~~\n[[a]]\n~~~~\n[[b]]');
    expect(m).not.toContain('[[a]]');
    expect(m).toContain('[[b]]');
  });
  it('does not close a fence with a shorter one', () => {
    const m = maskCode('````\n```\n[[a]]\n````\n[[b]]');
    expect(m).not.toContain('[[a]]');
    expect(m).toContain('[[b]]');
  });
});

describe('parseFrontmatter', () => {
  it('parses a mapping and strips the block', () => {
    const r = parseFrontmatter('---\ntitle: T\ntags: [a, b]\n---\nbody');
    expect(r.data).toEqual({ title: 'T', tags: ['a', 'b'] });
    expect(r.body).toBe('body');
  });
  it('handles empty frontmatter and CRLF', () => {
    expect(parseFrontmatter('---\n---\nx').body).toBe('x');
    expect(parseFrontmatter('---\r\ntitle: A\r\n---\r\nx').data).toEqual({ title: 'A' });
  });
  it('reports (never throws on) invalid YAML', () => {
    const r = parseFrontmatter('---\na: [unclosed\n---\nbody');
    expect(r.error).toBeTruthy();
    expect(r.body).toBe('body');
  });
  it('keeps dates as strings', () => {
    expect(parseFrontmatter('---\nd: 2024-05-01\n---\n').data.d).toBe('2024-05-01');
  });
  it('rejects a non-mapping document', () => {
    expect(parseFrontmatter('---\n- a\n- b\n---\n').error).toBeTruthy();
  });
});

describe('parseNote', () => {
  it('extracts wikilinks, embeds, aliases and headings, ignoring code', () => {
    const n = parseNote('N.md', '# T\n[[A|alias]] ![[img.png]] [[B#Head]] [[#local]]\n```\n[[Code]]\n```\n`[[Inline]]`\n## Sub');
    expect(n.links.sort()).toEqual(['A', 'B', 'img.png']);
    expect(n.headings).toEqual(['T', 'Sub']);
  });
  it('does not count # comments in code blocks as headings', () => {
    expect(parseNote('N.md', '```sh\n# comment\n```').headings).toEqual([]);
  });
  it('extracts Unicode tags, nested tags, ignores numeric-only and code', () => {
    const n = parseNote('N.md', '#économie #über #a/b/ #2024 #q1-2024 `#code` x#nope\n```\n#fenced\n```');
    expect(n.tags.sort()).toEqual(['a/b', 'q1-2024', 'über', 'économie'].sort());
  });
  it('merges frontmatter tags in all forms', () => {
    expect(parseNote('N.md', '---\ntags: [x, "#y"]\n---\n').tags.sort()).toEqual(['x', 'y']);
    expect(parseNote('N.md', '---\ntags: a, b c\n---\n').tags.sort()).toEqual(['a', 'b', 'c']);
    expect(parseNote('N.md', '---\ntags:\n  - p\n  - q\n---\n').tags.sort()).toEqual(['p', 'q']);
  });
  it('reads title and aliases (list or comma string)', () => {
    const n = parseNote('f/N.md', '---\ntitle: Real\naliases: [One, Two]\n---\n');
    expect(n.title).toBe('Real');
    expect(n.aliases).toEqual(['One', 'Two']);
    expect(parseNote('f/N.md', '---\nalias: "X, Y"\n---\n').aliases).toEqual(['X', 'Y']);
    expect(parseNote('f/Note.md', '').title).toBe('Note');
  });
  it('infers property types', () => {
    const n = parseNote('N.md', '---\na: 1\nb: true\nc: 2024-01-02\nd: 2024-01-02 10:30\ne: [x]\nf: hi\n---\n');
    expect(n.propTypes).toMatchObject({ a: 'number', b: 'checkbox', c: 'date', d: 'datetime', e: 'list', f: 'text' });
  });
});

describe('typed relations (frontmatter only)', () => {
  it('extracts relations by key, with alias/heading stripped, deduplicated', () => {
    const n = parseNote('N.md', '---\nparent: "[[Proj|P]]"\nDepends_On: ["[[A]]", "[[B#h]]", "[[A]]"]\n---\n');
    expect(n.relations).toEqual([
      { type: 'parent', target: 'Proj', key: 'parent' },
      { type: 'depends-on', target: 'A', key: 'Depends_On' },
      { type: 'depends-on', target: 'B', key: 'Depends_On' },
    ]);
    // frontmatter relations are real links too
    expect(n.links.sort()).toEqual(['A', 'B', 'Proj']);
  });
  it('does not treat body wikilinks or reserved keys as relations', () => {
    const n = parseNote('N.md', '---\naliases: ["[[X]]"]\ntitle: "[[T]]"\n---\n[[Body]]');
    expect(n.relations).toEqual([]);
  });
  it('flags invalid type names and unquoted wikilinks, without losing the link', () => {
    const n = parseNote('N.md', '---\n"2bad key!": "[[A]]"\nparent: [[B]]\n---\n');
    expect(n.diagnostics.map((d) => d.code).sort()).toEqual(['invalid-relation-type', 'unquoted-wikilink']);
    expect(n.relations).toEqual([]);
    expect(n.links).toContain('A');
  });
  it('ignores relation values without wikilinks', () => {
    expect(parseNote('N.md', '---\nstatus: draft\nowner: bob\n---\n').relations).toEqual([]);
  });
  it('reports invalid frontmatter as a diagnostic', () => {
    expect(parseNote('N.md', '---\na: [x\n---\nbody').diagnostics[0].code).toBe('frontmatter-invalid');
  });
});
