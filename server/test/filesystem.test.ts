import { afterAll, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { freshEnv } from './helpers';

const envs: Awaited<ReturnType<typeof freshEnv>>[] = [];
afterAll(async () => {
  await Promise.all(envs.map((env) => fs.rm(env.root, { recursive: true, force: true })));
});

describe('atomic vault writes', () => {
  it('keeps concurrent replacement writes complete and leaves no temporary files', async () => {
    const env = await freshEnv({ 'Research.md': 'starting version' });
    envs.push(env);
    const { loadSettings } = await import('../src/services/settings');
    await loadSettings();
    const { writeFileText } = await import('../src/services/vault');
    const versions = Array.from({ length: 32 }, (_, i) => `version-${i}-${'content '.repeat(256)}`);

    await Promise.all(versions.map((content) => writeFileText('Research.md', content)));

    const actual = await fs.readFile(path.join(env.vault, 'Research.md'), 'utf8');
    expect(versions).toContain(actual);
    expect((await fs.readdir(env.vault)).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });
});
