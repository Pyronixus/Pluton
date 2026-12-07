import { test, expect } from './fixtures';
import { expectDisk, note, openNote, openToSide, paneText, tableHeader, typeAtEnd } from './helpers';

test.use({
  vaultFiles: {
    'A.md': 'alpha base',
    'B.md': 'bravo base',
    'C.md': 'charlie base',
  },
});

test.describe('two editors side by side', () => {
  test('two different notes are edited alternately and each is saved to its own file', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'A.md');
    await openToSide(page, 'B.md');
    await expect(page.locator('.split-pane .cm-content')).toContainText('bravo base');
    await typeAtEnd(page, 'main', ' MAIN-1');
    await typeAtEnd(page, 'split', ' SPLIT-1');
    await typeAtEnd(page, 'main', ' MAIN-2');
    await expectDisk(app, 'A.md', (s) => s === 'alpha base MAIN-1 MAIN-2');
    await expectDisk(app, 'B.md', (s) => s === 'bravo base SPLIT-1');
    // no cross-contamination
    expect(app.read('A.md')).not.toContain('SPLIT');
    expect(app.read('B.md')).not.toContain('MAIN');
  });

  test('each editor has its own undo history and keyboard shortcuts', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'A.md');
    await openToSide(page, 'B.md');
    await typeAtEnd(page, 'main', ' AAA');
    await page.waitForTimeout(700); // new undo group
    await typeAtEnd(page, 'split', ' BBB');
    await page.waitForTimeout(700);
    // undo in the main editor only removes its own typing
    await page.locator('.main-pane .cm-content').click();
    await page.keyboard.press('Control+z');
    expect(await paneText(page, 'main')).not.toContain('AAA');
    expect(await paneText(page, 'split')).toContain('BBB');
    // Ctrl+B in the side editor wraps ITS selection in bold markers (shortcuts follow the focused editor)
    await page.locator('.split-pane .cm-content').click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+b');
    await expectDisk(app, 'B.md', (s) => s.startsWith('**') && s.endsWith('**'));
    await expectDisk(app, 'A.md', (s) => s === 'alpha base'); // main was undone and saved
  });

  test('Ctrl+S saves both modified documents immediately', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'A.md');
    await openToSide(page, 'B.md');
    await typeAtEnd(page, 'main', ' ONE');
    await typeAtEnd(page, 'split', ' TWO');
    await page.keyboard.press('Control+s');
    await expectDisk(app, 'A.md', (s) => s.includes('ONE'), 3000);
    await expectDisk(app, 'B.md', (s) => s.includes('TWO'), 3000);
  });

  test('the same note in both panes mirrors edits, keeps independent undo, and is written coherently', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'A.md');
    await page.locator('button[title="Open to the right"]').click();
    await expect(page.locator('.split-pane .cm-content')).toContainText('alpha base');
    await typeAtEnd(page, 'main', ' MIRROR-1');
    await expect(page.locator('.split-pane .cm-content')).toContainText('MIRROR-1');
    await typeAtEnd(page, 'split', ' MIRROR-2');
    await expect(page.locator('.main-pane .cm-content')).toContainText('MIRROR-2');
    // an edit that arrived from the other pane is not undoable in this one
    await page.waitForTimeout(700);
    await page.locator('.main-pane .cm-content').click();
    await page.keyboard.press('Control+z'); // main undoes only ITS typing (MIRROR-1)
    await expect(page.locator('.main-pane .cm-content')).not.toContainText('MIRROR-1');
    await expect(page.locator('.split-pane .cm-content')).not.toContainText('MIRROR-1'); // mirrored back
    await expectDisk(app, 'A.md', (s) => s.includes('MIRROR-2') && !s.includes('MIRROR-1'));
  });

  test('caret and undo history survive switching tabs and coming back', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'A.md');
    await typeAtEnd(page, 'main', ' KEEP-ME');
    await page.waitForTimeout(1200); // saved
    await openNote(page, 'C.md');
    await openNote(page, 'A.md');
    await expect(page.locator('.main-pane .cm-content')).toContainText('KEEP-ME');
    await page.locator('.main-pane .cm-content').click();
    await page.keyboard.press('Control+z');
    await expect(page.locator('.main-pane .cm-content')).not.toContainText('KEEP-ME');
  });

  test('swapping panes keeps every edit and exchanges the roles', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'A.md');
    await openToSide(page, 'B.md');
    await typeAtEnd(page, 'main', ' EDIT-A');
    await typeAtEnd(page, 'split', ' EDIT-B');
    await page.locator('.split-pane button[title="Swap with the main pane"]').click();
    await expect(page.locator('.tab.active')).toHaveAttribute('title', 'B.md');
    await expect(page.locator('.main-pane .cm-content')).toContainText('EDIT-B');
    await expect(page.locator('.split-pane .cm-content')).toContainText('EDIT-A');
    await typeAtEnd(page, 'main', ' AFTER-SWAP');
    await expectDisk(app, 'A.md', (s) => s === 'alpha base EDIT-A');
    await expectDisk(app, 'B.md', (s) => s === 'bravo base EDIT-B AFTER-SWAP');
  });

  test('closing the side editor saves its pending edits', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'A.md');
    await openToSide(page, 'B.md');
    await typeAtEnd(page, 'split', ' BEFORE-CLOSE');
    await page.locator('.split-pane button[title="Close split"]').click();
    await expect(page.locator('.split-pane')).toHaveCount(0);
    await expectDisk(app, 'B.md', (s) => s.includes('BEFORE-CLOSE'), 5000);
  });

  test('offline: both editors keep their edits locally and both files reach the disk after reconnection', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'A.md');
    await openToSide(page, 'B.md');
    await page.context().setOffline(true);
    await typeAtEnd(page, 'main', ' OFF-A');
    await typeAtEnd(page, 'split', ' OFF-B');
    await page.waitForTimeout(2500);
    expect(app.read('A.md')).not.toContain('OFF-A');
    expect(app.read('B.md')).not.toContain('OFF-B');
    await page.context().setOffline(false);
    await expectDisk(app, 'A.md', (s) => s.includes('OFF-A'), 40_000);
    await expectDisk(app, 'B.md', (s) => s.includes('OFF-B'), 40_000);
  });

  test('a conflict preserves both the remote version and a newer local edit made while the copy is syncing', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'A.md');
    await page.context().setOffline(true);
    await typeAtEnd(page, 'main', ' LOCAL-FIRST');
    await page.waitForTimeout(1300); // local autosave has reached IndexedDB
    expect(app.read('A.md')).toBe('alpha base');
    await app.writeRemote('A.md', 'REMOTE-EDIT');
    expect(app.read('A.md')).toBe('REMOTE-EDIT');

    await page.route('**/api/files/content', async (route) => {
      let path = '';
      try { path = JSON.parse(route.request().postData() ?? '{}').path ?? ''; } catch { /* non-JSON request */ }
      if (route.request().method() === 'PUT' && path.includes('(conflict ')) {
        await new Promise((resolve) => setTimeout(resolve, 2200));
      }
      await route.continue();
    });
    const copying = page.waitForRequest((request) => {
      if (request.method() !== 'PUT') return false;
      try { return String(JSON.parse(request.postData() ?? '{}').path ?? '').includes('(conflict '); }
      catch { return false; }
    }, { timeout: 20_000 });
    await page.context().setOffline(false);
    await copying;
    await typeAtEnd(page, 'main', ' LOCAL-LATEST');
    await page.waitForTimeout(1100); // persist the newer edit before the conflict copy finishes

    const date = new Date().toISOString().slice(0, 10);
    const copy = `A (conflict ${date}).md`;
    await expectDisk(app, 'A.md', (content) => content === 'REMOTE-EDIT', 20_000);
    await expectDisk(app, copy, (content) => content.includes('LOCAL-FIRST') && content.includes('LOCAL-LATEST'), 20_000);
  });

  test('the side editor reopens with its note after a page reload (edits were saved)', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'A.md');
    await openToSide(page, 'B.md');
    await typeAtEnd(page, 'split', ' PERSIST');
    await expectDisk(app, 'B.md', (s) => s.includes('PERSIST'));
    await page.reload();
    await page.locator('.split-pane .cm-content').waitFor({ timeout: 15000 });
    await expect(page.locator('.split-pane .cm-content')).toContainText('PERSIST');
  });
});
void note; void tableHeader;
