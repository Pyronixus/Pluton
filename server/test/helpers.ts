import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';

/** Fresh DATA_DIR + VAULT_PATH and a clean module graph (config/settings are module singletons). */
export async function freshEnv(files: Record<string, string> = {}, env: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'pluton-test-'));
  const data = path.join(root, 'data');
  const vault = path.join(root, 'vault');
  mkdirSync(data, { recursive: true });
  mkdirSync(vault, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(vault, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  for (const k of ['PLUTON_PASSWORD', 'JWT_SECRET', 'NODE_ENV']) delete process.env[k];
  process.env.DATA_DIR = data;
  process.env.VAULT_PATH = vault;
  Object.assign(process.env, env);
  vi.resetModules();
  return { root, data, vault, write: (rel: string, c: string) => {
    const abs = path.join(vault, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, c);
  } };
}
