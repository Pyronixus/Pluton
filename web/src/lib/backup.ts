import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { api } from './api';
import { allNotes } from './idb';
import { getTree } from './localTree';
import { flattenFiles, TEXT_FILE_RE } from './treeOps';

const isoDay = () => new Date().toISOString().slice(0, 10);
const MAX_BACKUP_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_BACKUP_CONTENT_BYTES = 512 * 1024 * 1024;
const MAX_BACKUP_ENTRIES = 50_000;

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
  let totalBytes = 0;
  for (const n of notes) {
    const bytes = strToU8(n.content);
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_BACKUP_CONTENT_BYTES) throw new Error('Backup exceeds the 512 MiB uncompressed limit.');
    files[n.path] = bytes;
  }
  const have = new Set(notes.map((n) => n.path));
  const missing = flattenFiles(getTree()).filter((f) => TEXT_FILE_RE.test(f.path) && !have.has(f.path)).length;
  const zip = zipSync(files, { level: 6 });
  if (zip.byteLength > MAX_BACKUP_ARCHIVE_BYTES) throw new Error('Backup archive exceeds the 256 MiB compressed limit.');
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
  for (let i = 2; taken.has(candidate.toLowerCase()); i++) candidate = stem + ' (imported ' + isoDay() + ' ' + i + ')' + ext;
  return candidate;
}

const safePath = (p: string): string | null => {
  if (!p || p.startsWith('/') || p.startsWith('\\') || /^[a-z]:/i.test(p) || /[\u0000-\u001f:]/.test(p) || p.includes('\\')) return null;
  const clean = p;
  const segments = clean.split('/');
  if (clean.endsWith('/') || segments.some((s) => s === '..' || s === '' || s === '.' || s.startsWith('.'))) return null;
  return clean;
};

/** Validate ZIP directory metadata before decompression to bound memory and reject ambiguous paths. */
function validateBackupArchive(data: Uint8Array): number {
  if (data.byteLength > MAX_BACKUP_ARCHIVE_BYTES) throw new Error('Backup archive exceeds the 256 MiB compressed limit.');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const min = Math.max(0, data.byteLength - 22 - 0xffff);
  let end = -1;
  for (let i = data.byteLength - 22; i >= min; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0 || end + 22 > data.byteLength || end + 22 + view.getUint16(end + 20, true) !== data.byteLength) {
    throw new Error('The ZIP archive is incomplete or invalid.');
  }
  const disk = view.getUint16(end + 4, true);
  const directoryDisk = view.getUint16(end + 6, true);
  const onDisk = view.getUint16(end + 8, true);
  const count = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  const directoryOffset = view.getUint32(end + 16, true);
  if (disk !== 0 || directoryDisk !== 0 || onDisk !== count || count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new Error('Multi-disk and ZIP64 archives are not supported.');
  }
  if (count > MAX_BACKUP_ENTRIES || directoryOffset + directorySize > end) throw new Error('The ZIP archive has an invalid or excessive file directory.');

  let cursor = directoryOffset;
  let contentBytes = 0;
  const paths = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) throw new Error('The ZIP archive has a malformed file directory.');
    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    if (size === 0xffffffff) throw new Error('ZIP64 archives are not supported.');
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > end) throw new Error('The ZIP archive has a truncated file entry.');
    const name = new TextDecoder().decode(data.subarray(cursor + 46, cursor + 46 + nameLength));
    const path = safePath(name);
    if (path && TEXT_FILE_RE.test(path)) {
      const key = path.toLowerCase();
      if (paths.has(key)) throw new Error('The ZIP archive contains duplicate note paths.');
      paths.add(key);
      contentBytes += size;
      if (contentBytes > MAX_BACKUP_CONTENT_BYTES) throw new Error('Backup contents exceed the 512 MiB uncompressed limit.');
    }
    cursor = next;
  }
  if (cursor !== directoryOffset + directorySize) throw new Error('The ZIP archive file directory is inconsistent.');
  if (!paths.size) throw new Error('The ZIP archive contains no supported notes.');
  return contentBytes;
}

/** Import a backup .zip or loose text files. Never overwrites: differing notes arrive as "(imported …)" copies. */
export async function importFiles(files: File[]): Promise<ImportResult> {
  const incoming = new Map<string, string>();
  const incomingKeys = new Set<string>();
  const addIncoming = (path: string, content: string) => {
    const key = path.toLowerCase();
    if (incomingKeys.has(key)) throw new Error('The selected files contain duplicate paths.');
    incomingKeys.add(key);
    incoming.set(path, content);
  };
  let totalContentBytes = 0;
  let totalArchiveBytes = 0;
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      totalArchiveBytes += f.size;
      if (totalArchiveBytes > MAX_BACKUP_ARCHIVE_BYTES) throw new Error('Selected backups exceed the 256 MiB compressed limit.');
      const archive = new Uint8Array(await f.arrayBuffer());
      const expandedBytes = validateBackupArchive(archive);
      totalContentBytes += expandedBytes;
      if (totalContentBytes > MAX_BACKUP_CONTENT_BYTES) throw new Error('Selected backups exceed the 512 MiB import limit.');
      const entries = unzipSync(archive);
      const extractedBytes = Object.entries(entries).reduce((sum, [name, data]) => {
        const path = safePath(name);
        return path && TEXT_FILE_RE.test(path) ? sum + data.byteLength : sum;
      }, 0);
      if (extractedBytes > MAX_BACKUP_CONTENT_BYTES) throw new Error('Extracted backup contents exceed the 512 MiB limit.');
      for (const [name, data] of Object.entries(entries)) {
        const p = safePath(name);
        if (p && TEXT_FILE_RE.test(p)) addIncoming(p, strFromU8(data));
      }
    } else if (TEXT_FILE_RE.test(f.name)) {
      const p = safePath(f.name);
      if (p) {
        totalContentBytes += f.size;
        if (totalContentBytes > MAX_BACKUP_CONTENT_BYTES) throw new Error('Selected files exceed the 512 MiB import limit.');
        addIncoming(p, await f.text());
      }
    }
  }
  if (!incoming.size) throw new Error('No supported text files were selected.');
  const [cached, serverTree] = await Promise.all([allNotes(), api.tree()]);
  const existing = new Map(cached.map((n) => [n.path.toLowerCase(), n] as const));
  const serverPaths = new Map(flattenFiles(serverTree).map((f) => [f.path.toLowerCase(), f.path] as const));
  const taken = new Set([...existing.keys(), ...serverPaths.keys(), ...incomingKeys]);
  const result: ImportResult = { added: 0, skipped: 0, copies: 0 };
  for (const [path, content] of incoming) {
    const key = path.toLowerCase();
    const current = existing.get(key);
    const serverPath = serverPaths.get(key);
    let currentContent = current?.content;
    if (currentContent === undefined && serverPath) {
      try {
        const remote = await api.read(serverPath);
        currentContent = typeof remote === 'string' ? remote : remote.content;
      } catch {
        // If the server is offline, preserve the imported version as a separate copy.
      }
    }
    if (!current && !serverPath) {
      await api.write(path, content);
      result.added++;
    } else if (currentContent === content) {
      result.skipped++;
    } else {
      const copy = conflictName(path, taken);
      taken.add(copy.toLowerCase());
      await api.write(copy, content);
      result.copies++;
    }
  }
  return result;
}
