import { test as base, expect, type Page, type APIRequestContext } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const PASSWORD = 'e2e-test-password';
const ROOT = path.resolve(__dirname, '..');

async function removeSyntheticRoot(root: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      rmSync(root, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTEMPTY') throw error;
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw lastError;
}

export interface App {
  url: string;
  vault: string;
  data: string;
  page: Page;
  /** Read a vault file from disk (what the server actually saved). */
  read: (rel: string) => string;
  exists: (rel: string) => boolean;
  write: (rel: string, content: string) => void;
  /** Update a synthetic vault file through the authenticated server API. */
  writeRemote: (rel: string, content: string) => Promise<void>;
  /** Stop and restart the server process (same data/vault). */
  restart: () => Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, 'localhost', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function waitUp(url: string, proc: ChildProcess, log: () => string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw new Error(`server exited early:\n${log()}`);
    try {
      const r = await fetch(`${url}/auth/status`);
      if (r.ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server did not start:\n${log()}`);
}

export const test = base.extend<{ vaultFiles: Record<string, string>; app: App }>({
  vaultFiles: [{}, { option: true }],
  app: async ({ browser, vaultFiles }, use) => {
    const root = mkdtempSync(path.join(tmpdir(), 'pluton-e2e-'));
    const data = path.join(root, 'data');
    const vault = path.join(root, 'vault');
    mkdirSync(data, { recursive: true });
    mkdirSync(vault, { recursive: true });
    const write = (rel: string, content: string) => {
      const abs = path.join(vault, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    };
    for (const [rel, c] of Object.entries(vaultFiles)) write(rel, c);

    const port = await freePort();
    const url = `http://localhost:${port}`;
    let proc: ChildProcess | null = null;
    let output = '';
    const start = async () => {
      output = '';
      proc = spawn(process.execPath, [path.join(ROOT, 'server/dist/index.js')], {
        env: { ...process.env, PORT: String(port), HOST: 'localhost', DATA_DIR: data, VAULT_PATH: vault, NODE_ENV: 'test', PLUTON_PASSWORD: '' },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      proc.stdout?.on('data', (d) => (output += d));
      proc.stderr?.on('data', (d) => (output += d));
      await waitUp(url, proc, () => output);
    };
    const stop = async () => {
      if (!proc) return;
      const p = proc;
      const exited = new Promise<void>((resolve) => {
        p.once('exit', () => resolve());
      });
      await new Promise<void>((resolve) => {
        p.send({ type: 'shutdown' }, (error) => {
          if (error) resolve();
          else resolve();
        });
      });
      await Promise.race([
        exited,
        new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
      ]);
      if (p.exitCode === null) p.kill();
      await exited;
      proc = null;
    };
    await start();

    // First-run setup with the one-time token (the real flow, no default password).
    const token = readFileSync(path.join(data, 'setup-token'), 'utf8').trim();
    const ctx = await browser.newContext();
    const api: APIRequestContext = ctx.request;
    const r = await api.post(`${url}/auth/setup`, { data: { token, password: PASSWORD } });
    expect(r.ok(), 'first-run setup').toBeTruthy();
    const page = await ctx.newPage();
    await page.goto(url);
    await page.locator('.sidebar').waitFor(); // app shell rendered (session accepted)
    await page.waitForLoadState('networkidle'); // global key handlers + vault index are up

    await use({
      url,
      vault,
      data,
      page,
      read: (rel) => readFileSync(path.join(vault, rel), 'utf8'),
      exists: (rel) => existsSync(path.join(vault, rel)),
      write,
      writeRemote: async (rel, content) => {
        const response = await api.put(`${url}/api/files/content`, { data: { path: rel, content } });
        if (!response.ok()) throw new Error(`synthetic remote write failed: ${response.status()}`);
      },
      restart: async () => {
        await stop();
        await start();
      },
    });
    await ctx.close();
    await stop();
    await removeSyntheticRoot(root);
  },
});

export { expect };
