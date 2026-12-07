import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';

const mocks = vi.hoisted(() => ({
  allNotes: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  tree: vi.fn(),
  getTree: vi.fn(),
}));

vi.mock('../src/lib/idb', () => ({ allNotes: mocks.allNotes }));
vi.mock('../src/lib/api', () => ({ api: { read: mocks.read, write: mocks.write, tree: mocks.tree } }));
vi.mock('../src/lib/localTree', () => ({ getTree: mocks.getTree }));

import { exportVault, importFiles } from '../src/lib/backup';

const EMPTY_TREE = { name: '', path: '', type: 'folder' as const, children: [] };
const asFile = (name: string, bytes: Uint8Array): File => ({
  name,
  size: bytes.byteLength,
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  text: async () => new TextDecoder().decode(bytes),
}) as File;
const archiveFile = (files: Record<string, string>) =>
  asFile('backup.zip', zipSync(Object.fromEntries(Object.entries(files).map(([p, content]) => [p, strToU8(content)]))));

beforeEach(() => {
  mocks.allNotes.mockReset();
  mocks.read.mockReset().mockRejectedValue(new Error('offline'));
  mocks.write.mockReset().mockResolvedValue(undefined);
  mocks.tree.mockReset().mockResolvedValue(EMPTY_TREE);
  mocks.getTree.mockReset().mockReturnValue(EMPTY_TREE);
});

describe('vault backups', () => {
  it('exports and restores Markdown frontmatter and canvas content', async () => {
    const markdown = '---\ntitle: Research\nstatus: draft\n---\n# Research\nKeep this metadata.';
    const canvas = JSON.stringify({ nodes: [{ id: 'one', type: 'text', text: 'Canvas data' }], edges: [] });
    const exportTree = {
      ...EMPTY_TREE,
      children: [
        { name: 'Research.md', path: 'Research.md', type: 'file' as const },
        { name: 'Map.canvas', path: 'Map.canvas', type: 'file' as const },
        { name: 'NotMirrored.md', path: 'NotMirrored.md', type: 'file' as const },
      ],
    };
    mocks.getTree.mockReturnValue(exportTree);
    mocks.allNotes.mockResolvedValueOnce([
      { path: 'Research.md', content: markdown },
      { path: 'Map.canvas', content: canvas },
    ]).mockResolvedValueOnce([]);

    const backup = await exportVault();
    expect(backup.count).toBe(2);
    expect(backup.missing).toBe(1);
    await importFiles([asFile('backup.zip', new Uint8Array(await backup.blob.arrayBuffer()))]);

    expect(mocks.write.mock.calls).toEqual([
      ['Research.md', markdown],
      ['Map.canvas', canvas],
    ]);
  });

  it('imports loose Markdown, Markdown alias, TXT, and Canvas files without changing contents', async () => {
    mocks.allNotes.mockResolvedValue([]);
    const files = [
      asFile('Loose.md', strToU8('---\ntitle: Loose\n---\n# Markdown')),
      asFile('Alias.markdown', strToU8('# Markdown alias')),
      asFile('Plain.txt', strToU8('Plain text')),
      asFile('Board.canvas', strToU8('{"nodes":[{"id":"n1","type":"text","text":"Canvas note"}],"edges":[]}')),
    ];

    const result = await importFiles(files);

    expect(result).toMatchObject({ added: 4, copies: 0, skipped: 0 });
    expect(mocks.write.mock.calls).toEqual([
      ['Loose.md', '---\ntitle: Loose\n---\n# Markdown'],
      ['Alias.markdown', '# Markdown alias'],
      ['Plain.txt', 'Plain text'],
      ['Board.canvas', '{"nodes":[{"id":"n1","type":"text","text":"Canvas note"}],"edges":[]}'],
    ]);
  });

  it('preserves a server note even when it is not cached on this device', async () => {
    mocks.allNotes.mockResolvedValue([]);
    mocks.tree.mockResolvedValue({
      ...EMPTY_TREE,
      children: [{ name: 'Research.md', path: 'Research.md', type: 'file' }],
    });

    const result = await importFiles([archiveFile({ 'Research.md': 'Backup version' })]);

    expect(result).toMatchObject({ added: 0, copies: 1, skipped: 0 });
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.write.mock.calls[0][0]).toMatch(/^Research \(imported \d{4}-\d{2}-\d{2}\)\.md$/);
    expect(mocks.write.mock.calls[0][1]).toBe('Backup version');
  });

  it('skips an identical server note that is not cached on this device', async () => {
    mocks.allNotes.mockResolvedValue([]);
    mocks.tree.mockResolvedValue({ ...EMPTY_TREE, children: [{ name: 'Research.md', path: 'Research.md', type: 'file' }] });
    mocks.read.mockResolvedValue({ path: 'Research.md', content: 'Same content' });

    const result = await importFiles([archiveFile({ 'Research.md': 'Same content' })]);

    expect(result).toMatchObject({ added: 0, copies: 0, skipped: 1 });
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('rejects a corrupt archive before any note is written', async () => {
    mocks.allNotes.mockResolvedValue([]);
    await expect(importFiles([asFile('broken.zip', Uint8Array.of(1, 2, 3, 4))])).rejects.toThrow(/incomplete or invalid/i);
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.tree).not.toHaveBeenCalled();
  });

  it('rejects a truncated backup before any note is written', async () => {
    mocks.allNotes.mockResolvedValue([]);
    const valid = zipSync({ 'Note.md': strToU8('note content') });
    await expect(importFiles([asFile('truncated.zip', valid.subarray(0, valid.length - 8))])).rejects.toThrow(/incomplete or invalid/i);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('ignores traversal, absolute, drive, and hidden paths while importing safe notes', async () => {
    mocks.allNotes.mockResolvedValue([]);
    const result = await importFiles([archiveFile({
      '../escape.md': 'outside',
      '/absolute.md': 'outside',
      'C:/drive.md': 'outside',
      '.pluton/nova.json': '{}',
      '.trash/old.md': 'internal',
      'folder/.hidden.md': 'hidden note',
      'safe.md': 'valid note',
    })]);

    expect(result).toMatchObject({ added: 1, copies: 0 });
    expect(mocks.write).toHaveBeenCalledWith('safe.md', 'valid note');
  });

  it('rejects duplicate archive paths before writing anything', async () => {
    mocks.allNotes.mockResolvedValue([]);
    const bytes = zipSync({
      'Same.md': strToU8('first'),
      'same.md': strToU8('different case'),
    });
    await expect(importFiles([asFile('duplicates.zip', bytes)])).rejects.toThrow();
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('rejects an oversized archive before reading it', async () => {
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0));
    const oversized = {
      name: 'oversized.zip',
      size: 256 * 1024 * 1024 + 1,
      arrayBuffer,
      text: vi.fn(),
    } as unknown as File;

    await expect(importFiles([oversized])).rejects.toThrow(/256 MiB/);
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it('rejects an archive that declares excessive expanded content before extraction', async () => {
    const bytes = zipSync({ 'Large.md': strToU8('small placeholder') });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let central = -1;
    for (let i = 0; i + 46 <= bytes.length; i++) {
      if (view.getUint32(i, true) === 0x02014b50) { central = i; break; }
    }
    expect(central).toBeGreaterThanOrEqual(0);
    view.setUint32(central + 24, 512 * 1024 * 1024 + 1, true);

    await expect(importFiles([asFile('expanded.zip', bytes)])).rejects.toThrow(/512 MiB/);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('reports a write error and preserves the earlier successful write in a sequential import', async () => {
    mocks.allNotes.mockResolvedValue([]);
    mocks.write.mockImplementation(async (path: string) => {
      if (path === 'Second.md') throw new Error('simulated disk full');
    });

    await expect(importFiles([
      asFile('First.md', strToU8('first note')),
      asFile('Second.md', strToU8('second note')),
    ])).rejects.toThrow('simulated disk full');

    expect(mocks.write.mock.calls.map(([path]) => path)).toEqual(['First.md', 'Second.md']);
  });
});
