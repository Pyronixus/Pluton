import { describe, expect, it } from 'vitest';
import { NOVA_CONFIG_VERSION, RelationRegistry, normalizeRelationType, parseNovaConfig } from '../src/index';

describe('normalizeRelationType', () => {
  it('normalizes and validates', () => {
    expect(normalizeRelationType('Depends On')).toBe('depends-on');
    expect(normalizeRelationType('part_of')).toBe('part-of');
    expect(normalizeRelationType('1abc')).toBeNull();
    expect(normalizeRelationType('é')).toBeNull();
    expect(normalizeRelationType('x'.repeat(41))).toBeNull();
  });
});

describe('RelationRegistry', () => {
  it('has built-in inverses and symmetric types', () => {
    const r = new RelationRegistry();
    expect(r.inverseOf('parent')).toBe('child');
    expect(r.inverseOf('related')).toBe('related');
    expect(r.inverseOf('unknown-type')).toBe('unknown-type');
  });
  it('adds custom types and auto-declares the reverse side', () => {
    const r = new RelationRegistry([{ name: 'mentors', inverse: 'mentored-by' }]);
    expect(r.inverseOf('mentors')).toBe('mentored-by');
    expect(r.inverseOf('mentored-by')).toBe('mentors');
  });
  it('does not allow redefining built-ins', () => {
    expect(new RelationRegistry([{ name: 'parent', inverse: 'zzz' }]).inverseOf('parent')).toBe('child');
  });
});

describe('parseNovaConfig', () => {
  it('accepts a valid file', () => {
    const { config, errors } = parseNovaConfig({ version: 1, relationTypes: [{ name: 'mentors', inverse: 'mentored-by', label: 'Mentors' }] });
    expect(errors).toEqual([]);
    expect(config.relationTypes).toEqual([{ name: 'mentors', inverse: 'mentored-by', label: 'Mentors' }]);
  });
  it('defaults a missing version to the current one', () => {
    expect(parseNovaConfig({}).config.version).toBe(NOVA_CONFIG_VERSION);
  });
  it('rejects newer versions whole, without throwing', () => {
    const { config, errors } = parseNovaConfig({ version: 99, relationTypes: [{ name: 'a' }] });
    expect(config.relationTypes).toEqual([]);
    expect(errors[0].code).toBe('config-invalid');
  });
  it('drops invalid / duplicate / built-in entries and reports each', () => {
    const { config, errors } = parseNovaConfig({
      relationTypes: [{ name: 'Bad Name' }, { name: 'parent' }, { name: 'ok' }, { name: 'ok' }, { name: 'x', inverse: 'x' }, 5],
    });
    expect(config.relationTypes.map((d) => d.name)).toEqual(['ok']);
    expect(errors).toHaveLength(5);
  });
  it('rejects non-object input', () => {
    expect(parseNovaConfig([]).errors).toHaveLength(1);
    expect(parseNovaConfig(null).errors).toHaveLength(1);
    expect(parseNovaConfig({ version: 'x' }).errors).toHaveLength(1);
  });
});
