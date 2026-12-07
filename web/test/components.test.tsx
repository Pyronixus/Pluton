// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const tableMock = vi.fn();
const propertiesMock = vi.fn();
const relationsMock = vi.fn();
const relatedMock = vi.fn();
const searchMock = vi.fn();
const searchMatchesMock = vi.fn();
vi.mock('../src/lib/vaultIndex', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/vaultIndex')>();
  return {
    ...actual,
    table: (...a: unknown[]) => tableMock(...a),
    properties: (...a: unknown[]) => propertiesMock(...a),
    relations: (...a: unknown[]) => relationsMock(...a),
    related: (...a: unknown[]) => relatedMock(...a),
  };
});
vi.mock('../src/lib/api', () => ({ api: { search: (...a: unknown[]) => searchMock(...a), searchMatches: (...a: unknown[]) => searchMatchesMock(...a) } }));

import TableView from '../src/components/TableView';
import RelationsPanel from '../src/components/RelationsPanel';
import SearchPanel from '../src/components/SearchPanel';
import { setLocale } from '../src/lib/i18n';
import { useStore } from '../src/lib/store';

const RESULT = {
  columns: ['title', 'tags', 'mtime'],
  total: 2,
  rows: [
    { path: 'A.md', title: 'Alpha', values: { title: 'Alpha', tags: ['x'], mtime: 0 } },
    { path: 'Dir/B.md', title: 'Beta', values: { title: 'Beta', tags: [], mtime: 0 } },
  ],
};

beforeEach(() => {
  localStorage.clear();
  setLocale('en');
  tableMock.mockReset().mockResolvedValue(RESULT);
  propertiesMock.mockReset().mockResolvedValue({ properties: [{ key: 'status', type: 'text', count: 2 }, { key: 'title', type: 'text', count: 2 }] });
  relationsMock.mockReset();
  relatedMock.mockReset();
  searchMock.mockReset().mockResolvedValue({ hits: [] });
  searchMatchesMock.mockReset().mockResolvedValue({ matches: [] });
  useStore.setState({ openFile: vi.fn(async () => {}), openToSide: vi.fn(async () => {}), activePath: 'Note.md' } as any);
});
afterEach(cleanup);

describe('TableView', () => {
  it('loads rows with default columns and shows the localized count', async () => {
    render(<TableView />);
    expect(await screen.findByText('Alpha')).toBeTruthy();
    expect(tableMock.mock.calls[0][0]).toMatchObject({ query: '', columns: ['title', 'tags', 'mtime'], limit: 500 });
    expect(screen.getByText('2 notes')).toBeTruthy();
    expect(screen.getByText('#x')).toBeTruthy();
  });
  it('sorts on header click: asc → desc → none', async () => {
    render(<TableView />);
    await screen.findByText('Alpha');
    const headBtn = () => within(screen.getByRole('columnheader', { name: /Title/ })).getByRole('button');
    fireEvent.click(headBtn());
    await waitFor(() => expect(tableMock.mock.calls.at(-1)![0].sort).toEqual({ key: 'title', dir: 'asc' }));
    fireEvent.click(headBtn());
    await waitFor(() => expect(tableMock.mock.calls.at(-1)![0].sort).toEqual({ key: 'title', dir: 'desc' }));
    fireEvent.click(headBtn());
    await waitFor(() => expect(tableMock.mock.calls.at(-1)![0].sort).toBeUndefined());
  });
  it('sends the filter after the debounce', async () => {
    render(<TableView />);
    await screen.findByText('Alpha');
    fireEvent.change(screen.getByPlaceholderText(/Filter notes/), { target: { value: '[status:draft]' } });
    await waitFor(() => expect(tableMock.mock.calls.at(-1)![0].query).toBe('[status:draft]'), { timeout: 2000 });
  });
  it('adds and removes columns, offering vault properties (without duplicating built-ins) and persisting the choice', async () => {
    render(<TableView />);
    await screen.findByText('Alpha');
    const add = screen.getByLabelText('Add column…') as HTMLSelectElement;
    await waitFor(() => expect(within(add).getByText('status')).toBeTruthy());
    expect(within(add).queryAllByText('Title')).toHaveLength(0); // already a column, not offered twice
    fireEvent.change(add, { target: { value: 'status' } });
    await waitFor(() => expect(tableMock.mock.calls.at(-1)![0].columns).toEqual(['title', 'tags', 'mtime', 'status']));
    fireEvent.click(screen.getByLabelText('Remove column Tags'));
    await waitFor(() => expect(tableMock.mock.calls.at(-1)![0].columns).toEqual(['title', 'mtime', 'status']));
    expect(JSON.parse(localStorage.getItem('pluton-table-view')!).columns).toEqual(['title', 'mtime', 'status']);
  });
  it('restores the saved view and ignores corrupt saved data', async () => {
    localStorage.setItem('pluton-table-view', JSON.stringify({ query: 'q', columns: ['path'], sort: { key: 'path', dir: 'desc' } }));
    render(<TableView />);
    await waitFor(() => expect(tableMock).toHaveBeenCalled());
    expect(tableMock.mock.calls[0][0]).toMatchObject({ query: 'q', columns: ['path'], sort: { key: 'path', dir: 'desc' } });
    cleanup();
    tableMock.mockClear();
    localStorage.setItem('pluton-table-view', '{not json');
    render(<TableView />);
    await waitFor(() => expect(tableMock).toHaveBeenCalled());
    expect(tableMock.mock.calls[0][0].columns).toEqual(['title', 'tags', 'mtime']);
  });
  it('opens a note on click, and to the side with Ctrl/⌘', async () => {
    render(<TableView />);
    fireEvent.click(await screen.findByText('Beta'));
    expect(useStore.getState().openFile).toHaveBeenCalledWith('Dir/B.md');
    fireEvent.click(screen.getByText('Alpha'), { ctrlKey: true });
    expect(useStore.getState().openToSide).toHaveBeenCalledWith('A.md');
  });
  it('shows empty and error states, and the truncation note', async () => {
    tableMock.mockResolvedValue({ columns: ['title'], rows: [], total: 0 });
    render(<TableView />);
    expect(await screen.findByText('No notes match this filter.')).toBeTruthy();
    cleanup();
    tableMock.mockRejectedValue(new Error('x'));
    render(<TableView />);
    expect(await screen.findByText('Could not load the table.')).toBeTruthy();
    cleanup();
    tableMock.mockResolvedValue({ ...RESULT, total: 900 });
    render(<TableView />);
    expect(await screen.findByText(/Showing the first 2 of 900/)).toBeTruthy();
  });
  it('re-renders in another language when the locale changes', async () => {
    render(<TableView />);
    await screen.findByText('Alpha');
    setLocale('fr');
    expect(await screen.findByText('2 notes')).toBeTruthy(); // French plural of 2
    expect(screen.getByRole('columnheader', { name: /Titre/ })).toBeTruthy();
    expect(screen.getByPlaceholderText(/Filtrer les notes/)).toBeTruthy();
  });
});

describe('RelationsPanel', () => {
  const data = {
    outgoing: [
      { type: 'parent', from: 'Note.md', to: 'Proj.md', target: 'Proj', explicit: true },
      { type: 'depends-on', from: 'Note.md', to: null, target: 'Ghost', explicit: true },
    ],
    incoming: [{ type: 'child', from: 'Kid.md', to: 'Note.md', target: 'Note', explicit: false, viaType: 'parent' }],
    diagnostics: [{ code: 'unresolved-relation', path: 'Note.md', key: 'depends-on', target: 'Ghost', message: 'x' }],
  };
  it('shows declared, incoming, issues and related notes with reasons; links open notes', async () => {
    relationsMock.mockResolvedValue(data);
    relatedMock.mockResolvedValue({ related: [{ path: 'Z.md', title: 'Zed', score: 5, reasons: [{ code: 'shared-tags', tags: ['t'] }] }] });
    render(<RelationsPanel />);
    expect(await screen.findByText('Declared in this note')).toBeTruthy();
    expect(screen.getByText('Depends on')).toBeTruthy();
    expect(screen.getByText('(missing note)')).toBeTruthy();
    expect(screen.getByText('Child')).toBeTruthy();
    expect(screen.getByText('“depends-on” points to a missing note: Ghost')).toBeTruthy();
    expect(screen.getByText('Shared tags: #t')).toBeTruthy();
    fireEvent.click(screen.getByText('Proj'));
    expect(useStore.getState().openFile).toHaveBeenCalledWith('Proj.md');
    fireEvent.click(screen.getByText('Zed'));
    expect(useStore.getState().openFile).toHaveBeenCalledWith('Z.md');
  });
  it('explains how to add relations when there are none', async () => {
    relationsMock.mockResolvedValue({ outgoing: [], incoming: [], diagnostics: [] });
    relatedMock.mockResolvedValue({ related: [] });
    render(<RelationsPanel />);
    expect(await screen.findByText(/No typed relations yet/)).toBeTruthy();
  });
  it('asks to open a note when none (or a non-markdown file) is active', () => {
    useStore.setState({ activePath: null } as any);
    render(<RelationsPanel />);
    expect(screen.getByText('Open a note to see its relations.')).toBeTruthy();
    cleanup();
    useStore.setState({ activePath: 'pic.png' } as any);
    render(<RelationsPanel />);
    expect(screen.getByText('Open a note to see its relations.')).toBeTruthy();
    expect(relationsMock).not.toHaveBeenCalled();
  });
  it('is localized', async () => {
    relationsMock.mockResolvedValue(data);
    relatedMock.mockResolvedValue({ related: [] });
    setLocale('de');
    render(<RelationsPanel />);
    expect(await screen.findByText('In dieser Notiz angegeben')).toBeTruthy();
    expect(screen.getByText('Hängt ab von')).toBeTruthy();
  });
});

describe('SearchPanel', () => {
  it('localizes controls, shows a true empty state, and re-renders on language change', async () => {
    render(<SearchPanel />);
    const input = screen.getByPlaceholderText('Search (try tag:idea or path:notes)');
    fireEvent.change(input, { target: { value: 'absent' } });
    expect(await screen.findByText('No notes match this search.')).toBeTruthy();
    setLocale('fr');
    expect(await screen.findByPlaceholderText('Rechercher (essayez tag:idee ou path:notes)')).toBeTruthy();
    expect(await screen.findByText('Aucune note ne correspond à cette recherche.')).toBeTruthy();
  });

  it('reports a request failure separately from an empty result set', async () => {
    searchMock.mockRejectedValueOnce(new Error('offline'));
    render(<SearchPanel />);
    fireEvent.change(screen.getByPlaceholderText('Search (try tag:idea or path:notes)'), { target: { value: 'note' } });
    expect(await screen.findByText('Search is temporarily unavailable.')).toBeTruthy();
    expect(screen.queryByText('No notes match this search.')).toBeNull();
  });
});
