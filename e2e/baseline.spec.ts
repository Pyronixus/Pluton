import { test, expect } from './fixtures';
import { expectDisk, note, openNote, openRightPanel, reloadApp, setLanguage, tableHeader, typeAtEnd } from './helpers';
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';

const VAULT = {
  'Alpha.md': '---\ntitle: Alpha\nstatus: draft\npriority: 3\nparent: "[[Project]]"\n---\n# Alpha\nhello [[Beta]] the quick brown fox',
  'Beta.md': 'beta body #économie',
  'Project.md': '---\nstatus: active\npriority: 9\n---\nproject home',
  'Notes/Deep.md': 'deep note about the quick brown fox',
};
test.use({ vaultFiles: VAULT });

test.describe('existing behaviour (regression net)', () => {
  test('first-run setup produced a working session and the vault tree is shown', async ({ app }) => {
    const { page } = app;
    await expect(note(page, 'Alpha.md')).toBeVisible();
    await expect(note(page, 'Beta.md')).toBeVisible();
    await expect(page.locator('.tree-row[data-path="Notes"]')).toBeVisible();
  });

  test('editing a note autosaves to the file on disk', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Beta.md');
    await typeAtEnd(page, 'main', ' ADDED-LINE');
    await expectDisk(app, 'Beta.md', (s) => s.includes('ADDED-LINE') && s.startsWith('beta body #économie'));
  });

  test('wikilinks open the target note', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Alpha.md');
    await page.locator('.main-pane').getByText('Beta', { exact: true }).first().click();
    await expect(page.locator('.tab.active')).toHaveAttribute('title', 'Beta.md');
  });

  test('new note creates a file', async ({ app }) => {
    const { page } = app;
    await page.locator('.nav-action[title="New note"]').click();
    await expect(page.locator('.tab.active')).toHaveAttribute('title', 'Untitled.md');
    await expectDisk(app, 'Untitled.md', () => true);
  });

  test('search v2: phrase, exclusion, property filter, accented tag', async ({ app }) => {
    const { page } = app;
    await page.locator('.ribbon button[title^="Search"]').click();
    const input = page.locator('.search-input');
    const results = page.locator('.search-results .result-item, .search-results [data-path]');
    await input.fill('"quick brown"');
    const meta = page.locator('.search-meta');
    await expect(meta).toHaveText(/^2 notes/);
    await input.fill('quick -deep');
    await expect(meta).toHaveText(/^1 note(?!s)/);
    await input.fill('[priority>5]');
    await expect(meta).toHaveText(/^1 note(?!s)/);
    await input.fill('tag:économie');
    await expect(meta).toHaveText(/^1 note(?!s)/);
    void results;
  });

  test('vault backup exports notes with frontmatter and restores a deleted note', async ({ app }) => {
    const { page } = app;
    page.on('console', (message) => { if (message.type() === 'error') console.log('browser console:', message.text()); });
    const original = app.read('Project.md');
    await openNote(page, 'Project.md');
    await page.locator('.ribbon > button').last().click();
    await page.locator('.settings-nav button').nth(6).click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export .zip' }).click();
    const download = await downloadPromise;
    await expect(page.getByRole('status')).toContainText('4 notes exported');
    const backupPath = await download.path();
    expect(backupPath).toBeTruthy();
    expect(download.suggestedFilename()).toMatch(/^pluton-backup-.*\.zip$/);
    const exported = unzipSync(readFileSync(backupPath!));
    expect(strFromU8(exported['Project.md']!)).toBe(original);
    await page.keyboard.press('Escape');

    await note(page, 'Project.md').click({ button: 'right' });
    page.once('dialog', (dialog) => void dialog.accept());
    await page.locator('.context-menu .context-item', { hasText: /^Delete$/ }).click();
    await expect.poll(() => app.exists('Project.md')).toBe(false);
    await page.locator('.ribbon > button').last().click();
    await page.locator('.settings-nav button').nth(6).click();
    const backupInput = page.locator('input[type="file"]');
    await backupInput.setInputFiles({ name: download.suggestedFilename(), mimeType: 'application/zip', buffer: readFileSync(backupPath!) });
    await expect(page.getByRole('status')).toContainText('1 new note');
    await expect.poll(() => app.exists('Project.md')).toBe(true);
    expect(app.read('Project.md')).toBe(original);
  });

  test('Backup & Import accepts loose Markdown, TXT and Canvas files', async ({ app }) => {
    const { page } = app;
    await page.locator('.ribbon > button').last().click();
    await page.locator('.settings-nav button').nth(6).click();
    await page.locator('input[type="file"]').setInputFiles([
      { name: 'Loose.md', mimeType: 'text/markdown', buffer: Buffer.from('---\ntitle: Loose\n---\n# Markdown') },
      { name: 'Plain.txt', mimeType: 'text/plain', buffer: Buffer.from('Plain text note') },
      { name: 'Board.canvas', mimeType: 'application/json', buffer: Buffer.from('{"nodes":[{"id":"n1","type":"text","text":"Canvas note"}],"edges":[]}') },
    ]);
    await expect(page.getByRole('status')).toContainText('3 new notes');
    await expect.poll(() => app.exists('Loose.md')).toBe(true);
    await expect.poll(() => app.exists('Plain.txt')).toBe(true);
    await expect.poll(() => app.exists('Board.canvas')).toBe(true);
    expect(app.read('Loose.md')).toContain('title: Loose');
    expect(app.read('Plain.txt')).toBe('Plain text note');
    expect(JSON.parse(app.read('Board.canvas')).nodes[0].text).toBe('Canvas note');
  });

  test('Backup & Import announces an invalid archive through its accessible status', async ({ app }) => {
    const { page } = app;
    await page.locator('.ribbon > button').last().click();
    await page.locator('.settings-nav button').nth(6).click();
    await page.locator('input[type="file"]').setInputFiles({
      name: 'invalid.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('not a ZIP archive'),
    });
    await expect(page.getByRole('status')).toHaveText('Import failed. The archive may be invalid, incomplete, or too large.');
  });

  test('bookmarks and recent-file actions are keyboard-operable', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Alpha.md');
    await page.locator('.tool-btn[title="Bookmark"]').click();
    await page.locator('.ribbon button[title="Bookmarks & recent"]').click();

    const removeBookmark = page.getByRole('button', { name: 'Remove bookmark' });
    await expect(removeBookmark).toBeVisible();
    await removeBookmark.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('No bookmarks yet')).toBeVisible();

    const removeRecent = page.getByRole('button', { name: 'Remove from recent' });
    await expect(removeRecent).toBeVisible();
    await removeRecent.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('No recent files')).toBeVisible();
  });

  test('updated Search, Bookmarks, Orbit and Backup surfaces render in English and French', async ({ app }) => {
    const { page } = app;
    const checkLanguage = async (locale: 'en' | 'fr') => {
      const expected = locale === 'en'
        ? { bookmark: 'Bookmarks', recent: 'Recent', search: 'Search (try tag:idea or path:notes)', empty: 'No notes match this search.', orbit: 'For this note', backup: 'Backup & Import' }
        : { bookmark: 'Favoris', recent: 'Récents', search: 'Rechercher (essayez tag:idee ou path:notes)', empty: 'Aucune note ne correspond à cette recherche.', orbit: 'Pour cette note', backup: 'Sauvegarde et importation' };

      await page.locator('.ribbon button[title="Bookmarks & recent"]').click();
      await expect(page.locator('.panel-title').first()).toHaveText(expected.bookmark);
      await expect(page.locator('.panel-title').nth(1)).toHaveText(expected.recent);
      await page.keyboard.press('Control+Shift+f');
      const search = page.locator('.search-input');
      await expect(search).toHaveAttribute('placeholder', expected.search);
      await search.fill(`missing-${locale}-result`);
      await expect(page.getByText(expected.empty)).toBeVisible();
      await search.fill('');
      await page.locator('.right-tab[title="Orbit"]').click();
      await expect(page.getByRole('tab', { name: expected.orbit })).toBeVisible();
      await page.locator('.ribbon > button').last().click();
      await page.locator('.settings-nav button').nth(6).click();
      await expect(page.locator('.settings-content h2')).toHaveText(expected.backup);
      await page.keyboard.press('Escape');
    };

    await checkLanguage('en');
    await setLanguage(page, 'fr');
    await checkLanguage('fr');
  });

  test('Table view lists notes, filters and sorts', async ({ app }) => {
    const { page } = app;
    await page.keyboard.press('Control+Shift+y');
    await expect(page.locator('.nova-table')).toBeVisible();
    await expect(page.locator('.nova-table tbody tr')).toHaveCount(4);
    await page.getByPlaceholder(/Filter notes/).fill('[status:draft]');
    await expect(page.locator('.nova-table tbody tr')).toHaveCount(1);
    await expect(page.locator('.nova-table tbody tr td.td-title')).toHaveText('Alpha');
    await page.getByPlaceholder(/Filter notes/).fill('');
    await page.getByLabel('Add column…').selectOption('priority');
    await tableHeader(page, 'priority').click();
    await tableHeader(page, 'priority').click(); // desc
    await expect(page.locator('.nova-table tbody tr').first().locator('td.td-title')).toHaveText('Project');
    await page.locator('.nova-table tbody tr', { hasText: 'Project' }).click();
    await expect(page.locator('.tab.active')).toHaveAttribute('title', 'Project.md');
  });

  test('Relations panel shows declared and inverse relations', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Alpha.md');
    await openRightPanel(page, 'Relations');
    await expect(page.locator('.rel-panel')).toContainText('Parent');
    await expect(page.locator('.rel-panel')).toContainText('Project');
    await openNote(page, 'Project.md');
    await expect(page.locator('.rel-panel')).toContainText('Child');
    await expect(page.locator('.rel-panel')).toContainText('Alpha');
    await page.locator('.rel-panel .rel-link', { hasText: 'Alpha' }).first().click();
    await expect(page.locator('.tab.active')).toHaveAttribute('title', 'Alpha.md');
  });

  test('language switch translates the new UI live and persists across reload', async ({ app }) => {
    const { page } = app;
    await page.keyboard.press('Control+Shift+y');
    await setLanguage(page, 'fr');
    await expect(page.getByPlaceholder(/Filtrer les notes/)).toBeVisible();
    await reloadApp(page);
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await setLanguage(page, 'de');
    await expect(page.locator('.tab.active .title')).toHaveText('Tabelle');
    await setLanguage(page, '');
  });

  test('quick capture can keep a wikilink to the note where the idea came from', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Project.md');
    await page.keyboard.press('Control+Shift+K');
    const dialog = page.locator('.modal-bg [role="dialog"]');
    await expect(dialog).toBeVisible();
    await page.locator('.capture-input').fill('Review this later');
    await page.getByRole('button', { name: 'Link source note' }).click();
    await page.getByRole('button', { name: 'Capture', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expectDisk(app, 'Inbox.md', (content) => content.includes('Review this later') && content.includes('[[Project]]'));
  });

  test('dialogs: Escape closes them, focus is trapped inside and returns to the opener', async ({ app }) => {
    const { page } = app;
    const settings = page.locator('.ribbon > button').last();
    await settings.focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('.modal-bg [role="dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('.modal-bg'))).toBe(true); // never escapes the dialog
    }
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-bg')).toHaveCount(0);
    await expect(settings).toBeFocused();
  });

  test('theme toggle switches the root theme class', async ({ app }) => {
    const { page } = app;
    await expect(page.locator('#root > div').first()).toHaveClass(/theme-pluton/);
    await page.locator('.ribbon button[title="Toggle theme"]').click();
    await expect(page.locator('#root > div').first()).toHaveClass(/theme-aube/);
  });

  test('offline edits are kept locally and reach the disk after reconnection', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Beta.md');
    await page.context().setOffline(true);
    await typeAtEnd(page, 'main', ' OFFLINE-EDIT');
    await page.waitForTimeout(2500);
    expect(app.read('Beta.md')).not.toContain('OFFLINE-EDIT');
    await page.context().setOffline(false);
    await expectDisk(app, 'Beta.md', (s) => s.includes('OFFLINE-EDIT'), 40_000);
  });
});
