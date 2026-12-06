import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  NovaIndex,
  parseNovaConfig,
  type Diagnostic,
  type NovaSnapshot,
} from '@pluton/nova-core';
import { config, NOVA_SNAPSHOT_FILE } from '../config.js';
import { getSettings } from './settings.js';
import { getVaultRoot, listMarkdownFiles, resolveInVault } from './vault.js';

/**
 * Server adapter around the shared NOVA core. The Markdown files stay the source of
 * truth: everything here is derived and can be rebuilt (`rebuildNova`).
 */
export const nova = new NovaIndex();

let configDiagnostics: Diagnostic[] = [];
let snapshotTimer: NodeJS.Timeout | null = null;
const SNAPSHOT_DEBOUNCE_MS = 60_000;

const isMd = (p: string) => /\.(md|markdown)$/i.test(p);

/** Push search settings (fuzzy/prefix/indexFrontmatter) into the index. Cheap; call per query. */
export async function applyNovaSettings(): Promise<void> {
  const s = await getSettings();
  nova.configure({ fuzzy: s.search.fuzzy, prefix: s.search.prefix, indexFrontmatter: s.search.indexFrontmatter });
}

/** Load `<vault>/.pluton/nova.json` (optional). Invalid content never breaks indexing. */
export async function loadNovaConfig(): Promise<void> {
  const file = path.join(await getVaultRoot(), '.pluton', 'nova.json');
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch {
    configDiagnostics = [];
    nova.configure({ relationTypes: [] });
    return;
  }
  try {
    const { config: cfg, errors } = parseNovaConfig(JSON.parse(raw));
    configDiagnostics = errors;
    nova.configure({ relationTypes: cfg.relationTypes });
  } catch (e) {
    configDiagnostics = [{ code: 'config-invalid', path: '.pluton/nova.json', message: `Invalid JSON: ${(e as Error).message}` }];
    nova.configure({ relationTypes: [] });
  }
}

/** (Re)index one file from disk. Missing/unreadable files are removed from the index. */
export async function indexNote(rel: string): Promise<void> {
  if (!isMd(rel)) return;
  try {
    const abs = await resolveInVault(rel);
    const [content, st] = await Promise.all([fs.readFile(abs, 'utf8'), fs.stat(abs)]);
    nova.upsert(rel, content, st.mtimeMs);
    scheduleSnapshot();
  } catch {
    nova.remove(rel);
  }
}

/** Drop a note, or a whole folder, from the index. */
export function unindexNote(rel: string): void {
  nova.remove(rel, { prefix: true });
  scheduleSnapshot();
}

/** Re-index after a rename/move of a note or folder (reads the new location from disk). */
export async function reindexMoved(from: string, to: string): Promise<void> {
  nova.remove(from, { prefix: true });
  const files = (await listMarkdownFiles()).filter((f) => f === to || f.startsWith(to + '/'));
  for (const f of files) await indexNote(f);
  scheduleSnapshot();
}

async function statMtime(rel: string): Promise<number | null> {
  try {
    return (await fs.stat(await resolveInVault(rel))).mtimeMs;
  } catch {
    return null;
  }
}

/** Full rebuild from the files (what `/api/reindex` does). */
export async function rebuildNova(): Promise<void> {
  await applyNovaSettings();
  await loadNovaConfig();
  nova.clear();
  for (const rel of await listMarkdownFiles()) await indexNote(rel);
  await persistSnapshot();
}

/**
 * Boot: reuse the cached snapshot when it matches this vault and layout, then reconcile
 * it with the files (changed/new/deleted while the server was down). Falls back to a
 * full rebuild whenever anything looks off — the cache is never trusted over the files.
 */
export async function initNova(): Promise<{ restored: boolean; reindexed: number; removed: number }> {
  await applyNovaSettings();
  await loadNovaConfig();
  const s = await getSettings();
  const vault = await getVaultRoot();
  try {
    const wrapper = JSON.parse(await fs.readFile(NOVA_SNAPSHOT_FILE, 'utf8')) as {
      vault: string;
      indexFrontmatter: boolean;
      snapshot: NovaSnapshot;
    };
    if (wrapper.vault === vault && wrapper.indexFrontmatter === s.search.indexFrontmatter && nova.restore(wrapper.snapshot)) {
      const files = await listMarkdownFiles();
      const known = nova.mtimes();
      const present = new Set(files);
      let reindexed = 0;
      let removed = 0;
      for (const rel of files) {
        const m = await statMtime(rel);
        if (m === null) continue;
        if (known.get(rel) !== m) {
          await indexNote(rel);
          reindexed++;
        }
      }
      for (const rel of known.keys()) {
        if (!present.has(rel)) {
          nova.remove(rel);
          removed++;
        }
      }
      if (reindexed || removed) await persistSnapshot();
      return { restored: true, reindexed, removed };
    }
  } catch {
    /* no/invalid cache → rebuild */
  }
  nova.clear();
  const files = await listMarkdownFiles();
  for (const rel of files) await indexNote(rel);
  await persistSnapshot();
  return { restored: false, reindexed: files.length, removed: 0 };
}

async function persistSnapshot(): Promise<void> {
  try {
    const s = await getSettings();
    await fs.mkdir(config.dataDir, { recursive: true });
    const tmp = `${NOVA_SNAPSHOT_FILE}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ vault: await getVaultRoot(), indexFrontmatter: s.search.indexFrontmatter, snapshot: nova.toSnapshot() }));
    await fs.rename(tmp, NOVA_SNAPSHOT_FILE);
  } catch {
    /* cache only — non-fatal */
  }
}

function scheduleSnapshot(): void {
  if (snapshotTimer) return;
  snapshotTimer = setTimeout(() => {
    snapshotTimer = null;
    void persistSnapshot();
  }, SNAPSHOT_DEBOUNCE_MS);
  snapshotTimer.unref();
}

/** Parse diagnostics + config diagnostics, for the health endpoint. */
export function novaDiagnostics(path?: string): Diagnostic[] {
  return [...(path ? [] : configDiagnostics), ...nova.diagnostics(path)];
}
