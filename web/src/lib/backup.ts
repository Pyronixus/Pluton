import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { api } from './api';
import { allNotes } from './idb';
import { getTree } from './localTree';
import { flattenFiles, TEXT_FILE_RE } from './treeOps';

const isoDay = () => new Date().toISOString().slice(0, 10);

export interface ExportResult {
  blob: Blob;
  count: number;
  /** Text notes listed in the vault tree but not yet mirrored on this device. */
  missing: number;
}

/** Zip every note stored on this device (works fully offline). */
export async function exportVault(): Promise<ExportResult> {
  const notes = await allNotes();
  const files: Record<string, Uint8Array> = {};
  for (const n of notes) files[n.path] = strToU8(n.content);
  const have = new Set(notes.map((n) => n.path));
  const missing = flattenFiles(getTree()).filter((f) => TEXT_FILE_RE.test(f.path) && !have.has(f.path)).length;
  const zip = zipSync(files, { level: 6 });
  return { blob: new Blob([zip as BlobPart], { type: 'application/zip' }), count: notes.length, missing };
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function downloadApiExport(url: string, fallbackName: string): Promise<void> {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`Export failed (${response.status})`);
  const disposition = response.headers.get('content-disposition') ?? '';
  const nameMatch = /filename="([^"]+)"/i.exec(disposition);
  downloadBlob(await response.blob(), nameMatch?.[1] ?? fallbackName);
}

export async function downloadVault(): Promise<ExportResult> {
  const r = await exportVault();
  downloadBlob(r.blob, `pluton-backup-${isoDay()}.zip`);
  return r;
}

export interface ImportResult {
  added: number;
  skipped: number;
  copies: number;
}

function conflictName(path: string, taken: Set<string>): string {
  const m = /^(.*?)(\.[^./]+)?$/.exec(path);
  const stem = m?.[1] ?? path;
  const ext = m?.[2] ?? '';
  let candidate = `${stem} (imported ${isoDay()})${ext}`;
  for (let i = 2; taken.has(candidate); i++) candidate = `${stem} (imported ${isoDay()} ${i})${ext}`;
  return candidate;
}

const safePath = (p: string): string | null => {
  const clean = p.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.endsWith('/') || clean.split('/').some((s) => s === '..' || s === '' || s.startsWith('.'))) return null;
  return clean;
};

/** Import a backup .zip or loose text files. Never overwrites: differing notes arrive as "(imported …)" copies. */
export async function importFiles(files: File[]): Promise<ImportResult> {
  const incoming = new Map<string, string>();
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const entries = unzipSync(new Uint8Array(await f.arrayBuffer()));
      for (const [name, data] of Object.entries(entries)) {
        const p = safePath(name);
        if (p && TEXT_FILE_RE.test(p)) incoming.set(p, strFromU8(data));
      }
    } else if (TEXT_FILE_RE.test(f.name)) {
      const p = safePath(f.name);
      if (p) incoming.set(p, await f.text());
    }
  }
  const existing = new Map((await allNotes()).map((n) => [n.path, n.content] as const));
  const taken = new Set([...existing.keys(), ...incoming.keys()]);
  const result: ImportResult = { added: 0, skipped: 0, copies: 0 };
  for (const [path, content] of incoming) {
    const current = existing.get(path);
    if (current === undefined) {
      await api.write(path, content);
      result.added++;
    } else if (current === content) {
      result.skipped++;
    } else {
      const copy = conflictName(path, taken);
      taken.add(copy);
      await api.write(copy, content);
      result.copies++;
    }
  }
  return result;
}
