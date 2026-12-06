import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { expectDisk } from './helpers';

type App = Parameters<Parameters<typeof test>[2]>[0]['app'];
const def = (o: Record<string, unknown> = {}) => ({ schema: 1, id: 'wf-v', name: 'Tidy', enabled: false, trigger: { type: 'manual' }, conditions: [], actions: [{ type: 'add-tag', tag: 'a' }], ...o });
const put = async (app: App, id: string, doc: object, ifRevision?: number) => {
  const r = await app.page.request.put(`${app.url}/api/workflows/${id}${ifRevision ? `?ifRevision=${ifRevision}` : ''}`, { data: doc });
  expect(r.ok(), await r.text()).toBeTruthy();
};
/** rev1 Tidy → rev2 Tidy v2 (+condition, 2 actions) → rev3 Tidy v3 (current) */
const build = async (app: App, id = 'wf-v', enabled = false) => {
  const cond = [{ type: 'has-tag', tag: 'x' }];
  await put(app, id, def({ id, enabled }));
  await put(app, id, def({ id, enabled, name: 'Tidy v2', conditions: cond, actions: [{ type: 'add-tag', tag: 'a' }, { type: 'notice', message: 'hi' }] }), 1);
  await put(app, id, def({ id, enabled, name: 'Tidy v3', conditions: cond, actions: [{ type: 'add-tag', tag: 'b' }] }), 2);
};
const open = async (page: Page, name: string) => {
  await page.locator('[data-testid="ribbon-workflows"]').click();
  await page.locator('[data-testid="wf-item"]', { hasText: name }).locator('[data-testid="wf-versions-btn"]').click();
  await expect(page.locator('[data-testid="wf-versions"]')).toBeVisible();
};
const disk = (app: App, id = 'wf-v') => JSON.parse(app.read(`.pluton/workflows/${id}.json`));
const dlg = (page: Page) => page.locator('[data-testid="wf-versions"]');

test.describe('Workflow revisions', () => {
  test('lists revisions, shows what a restore would change, and restores as a new revision keeping all history', async ({ app }) => {
    const { page } = app;
    await build(app);
    await open(page, 'Tidy v3');
    const d = dlg(page);
    await expect(d.locator('[data-testid="wf-ver-current"]')).toContainText('Revision 3');
    await expect(d.locator('[data-testid="wf-ver-current"]')).toContainText('Current');
    await expect(d.locator('[data-testid="wf-ver-item"]')).toHaveCount(2);
    await expect(d.locator('[data-testid="wf-ver-item"]').nth(0)).toContainText('Revision 2');
    await expect(d.locator('[data-testid="wf-ver-item"]').nth(1)).toContainText('Revision 1');
    await expect(d.locator('[data-testid="wf-ver-diff"]')).toHaveCount(0);
    await expect(d.locator('[data-testid="wf-ver-restore"]')).toHaveCount(0);

    await d.locator('[data-testid="wf-ver-item"]').nth(0).click(); // revision 2
    const diff = d.locator('[data-testid="wf-ver-diff"]');
    await expect(d.locator('[data-testid="wf-ver-item"] button').nth(0)).toHaveAttribute('aria-pressed', 'true');
    await expect(diff.locator('[data-field="name"] pre')).toHaveText('- Tidy v3\n+ Tidy v2');
    await expect(diff.locator('[data-field="actions"] pre')).toContainText('- Add tag {"tag":"b"}');
    await expect(diff.locator('[data-field="actions"] pre')).toContainText('+ Show a message {"message":"hi"}');
    await expect(diff.locator('[data-field="conditions"]')).toHaveCount(0); // identical, so not listed

    await d.locator('[data-testid="wf-ver-item"]').nth(1).click(); // revision 1
    await expect(diff.locator('[data-field="conditions"] pre')).toHaveText('- has the tag {"tag":"x"}');
    await expect(d.locator('[data-testid="wf-ver-item"] button').nth(0)).toHaveAttribute('aria-pressed', 'false');

    await d.locator('[data-testid="wf-ver-restore"]').click();
    await expect(d.locator('[data-testid="wf-ver-confirm-text"]')).toContainText('Revision 4 will be created');
    await expect(d.locator('[data-testid="wf-ver-confirm-text"]')).toContainText('stays disabled');
    expect(disk(app)).toMatchObject({ revision: 3, name: 'Tidy v3' }); // nothing written before confirmation
    await d.locator('[data-testid="wf-ver-confirm"]').click();
    await expect(d).toHaveCount(0);
    await expect(page.locator('[data-testid="wf-item"]', { hasText: 'Tidy' }).first()).toContainText('Revision 4');
    expect(disk(app)).toMatchObject({ name: 'Tidy', revision: 4, enabled: false, conditions: [], actions: [{ type: 'add-tag', tag: 'a' }] });
    const versions = (await (await page.request.get(`${app.url}/api/workflows/wf-v/versions`)).json()).versions;
    expect(versions.map((v: { revision: number }) => v.revision)).toEqual([3, 2, 1]); // history intact, revision 3 preserved

    await open(page, 'Tidy');
    await expect(dlg(page).locator('[data-testid="wf-ver-current"]')).toContainText('Revision 4');
    await expect(dlg(page).locator('[data-testid="wf-ver-item"]')).toHaveCount(3);
  });

  test('a restore keeps the enabled state of the current workflow', async ({ app }) => {
    const { page } = app;
    await build(app, 'wf-on', true);
    await open(page, 'Tidy v3');
    await dlg(page).locator('[data-testid="wf-ver-item"]').nth(1).click();
    await dlg(page).locator('[data-testid="wf-ver-restore"]').click();
    await expect(dlg(page).locator('[data-testid="wf-ver-confirm-text"]')).toContainText('stays enabled');
    await dlg(page).locator('[data-testid="wf-ver-confirm"]').click();
    await expectDisk(app, '.pluton/workflows/wf-on.json', (c) => JSON.parse(c).revision === 4);
    expect(disk(app, 'wf-on')).toMatchObject({ name: 'Tidy', enabled: true });
  });

  test('a workflow changed elsewhere is never silently overwritten; reloading shows the latest revision', async ({ app }) => {
    const { page } = app;
    await build(app);
    await open(page, 'Tidy v3');
    await dlg(page).locator('[data-testid="wf-ver-item"]').nth(1).click();
    await dlg(page).locator('[data-testid="wf-ver-restore"]').click();
    await put(app, 'wf-v', def({ name: 'Changed elsewhere' }), 3); // someone else saves revision 4 meanwhile
    await dlg(page).locator('[data-testid="wf-ver-confirm"]').click();
    await expect(dlg(page).locator('[data-testid="wf-ver-problem"]')).toContainText('changed elsewhere');
    await expect(dlg(page).locator('[data-testid="wf-ver-confirm"]')).toHaveCount(0);
    expect(disk(app)).toMatchObject({ name: 'Changed elsewhere', revision: 4 });

    await dlg(page).locator('[data-testid="wf-ver-reload"]').click();
    await expect(dlg(page).locator('[data-testid="wf-ver-problem"]')).toHaveCount(0);
    await expect(dlg(page).locator('[data-testid="wf-ver-current"]')).toContainText('Revision 4');
    await expect(dlg(page).locator('[data-testid="wf-ver-item"]')).toHaveCount(3);
    await dlg(page).locator('[data-testid="wf-ver-item"]').nth(2).click(); // revision 1, now against revision 4
    await dlg(page).locator('[data-testid="wf-ver-restore"]').click();
    await dlg(page).locator('[data-testid="wf-ver-confirm"]').click();
    await expectDisk(app, '.pluton/workflows/wf-v.json', (c) => JSON.parse(c).revision === 5);
    expect(disk(app)).toMatchObject({ name: 'Tidy', revision: 5 });
  });

  test('a revision that is no longer valid is refused with the reasons, and nothing is written', async ({ app }) => {
    const { page } = app;
    await build(app);
    app.write('.pluton/workflows/.history/wf-v.r0.json', JSON.stringify(def({ name: 'Obsolete', actions: [{ type: 'does-not-exist' }] })));
    await open(page, 'Tidy v3');
    await dlg(page).locator('[data-testid="wf-ver-item"]', { hasText: 'Revision 0' }).click();
    await dlg(page).locator('[data-testid="wf-ver-restore"]').click();
    await dlg(page).locator('[data-testid="wf-ver-confirm"]').click();
    await expect(dlg(page).locator('[data-testid="wf-ver-problem"]')).toContainText('no longer valid');
    await expect(dlg(page).locator('[data-testid="wf-ver-problem"] code').first()).toBeVisible();
    expect(disk(app)).toMatchObject({ name: 'Tidy v3', revision: 3 });
  });

  test('exports complete workflow history and revisions as real JSON downloads with authorization', async ({ app, browser }) => {
    const { page } = app;
    await build(app);

    await put(app, 'wf-run', def({ id: 'wf-run', name: 'Run export', enabled: true, trigger: { type: 'manual' }, conditions: [], actions: [{ type: 'notice', message: 'exported run' }] }));
    const preview = await (await page.request.post(`${app.url}/api/workflows/wf-run/preview`, { data: { scope: 'vault' } })).json();
    const run = await page.request.post(`${app.url}/api/workflows/wf-run/run`, { data: { scope: 'vault', digest: preview.digest, confirm: true } });
    expect(run.ok()).toBeTruthy();

    const unauthorized = await browser.newContext();
    expect((await unauthorized.request.get(`${app.url}/api/workflows/history/export?format=json`)).status()).toBe(401);
    expect((await unauthorized.request.get(`${app.url}/api/workflows/versions/export?format=jsonl`)).status()).toBe(401);
    await unauthorized.close();

    await page.locator('[data-testid="ribbon-workflows"]').click();
    const revisionsJsonPromise = page.waitForEvent('download');
    await page.locator('[data-testid="wf-revisions-export-json"]').click();
    const revisionsJson = await revisionsJsonPromise;
    expect(revisionsJson.suggestedFilename()).toBe('pluton-workflow-revisions.json');
    const revisions = JSON.parse(readFileSync((await revisionsJson.path())!, 'utf8'));
    expect(revisions.format).toBe('pluton-workflow-revisions');
    expect(revisions.revisions.length).toBeGreaterThanOrEqual(2);

    const historyJsonlPromise = page.waitForEvent('download');
    await page.locator('[data-testid="wf-tab-history"]').click();
    await page.locator('[data-testid="wf-history-export-jsonl"]').click();
    const historyJsonl = await historyJsonlPromise;
    expect(historyJsonl.suggestedFilename()).toBe('pluton-workflow-history.jsonl');
    const historyText = readFileSync((await historyJsonl.path())!, 'utf8');
    expect(historyText.trim().split('\n').map((line) => JSON.parse(line)).some((run: any) => run.workflowId === 'wf-run')).toBe(true);
  });

  test('a workflow never modified shows an empty state and offers no restore', async ({ app }) => {
    const { page } = app;
    await put(app, 'wf-new', def({ id: 'wf-new', name: 'Fresh' }));
    await open(page, 'Fresh');
    await expect(dlg(page).locator('[data-testid="wf-ver-empty"]')).toBeVisible();
    await expect(dlg(page).locator('[data-testid="wf-ver-current"]')).toContainText('Revision 1');
    await expect(dlg(page).locator('[data-testid="wf-ver-item"]')).toHaveCount(0);
    await expect(dlg(page).locator('[data-testid="wf-ver-restore"]')).toHaveCount(0);
  });

  test('shows a loading state, then a recoverable error when the revisions cannot be loaded', async ({ app }) => {
    const { page } = app;
    await build(app);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let calls = 0;
    await page.route('**/api/workflows/wf-v/versions', async (route) => {
      calls++;
      await gate;
      if (calls === 1) await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'boom' }) });
      else await route.continue();
    });
    await page.locator('[data-testid="ribbon-workflows"]').click();
    await page.locator('[data-testid="wf-item"]', { hasText: 'Tidy v3' }).locator('[data-testid="wf-versions-btn"]').click();
    await expect(dlg(page).locator('[data-testid="wf-ver-loading"]')).toBeVisible();
    release();
    await expect(dlg(page).locator('[data-testid="wf-ver-error"]')).toContainText('Could not load the revisions');
    await expect(dlg(page).locator('[data-testid="wf-ver-restore"]')).toHaveCount(0);
    await dlg(page).getByRole('button', { name: 'Retry' }).click();
    await expect(dlg(page).locator('[data-testid="wf-ver-item"]')).toHaveCount(2);
    await expect(dlg(page).locator('[data-testid="wf-ver-error"]')).toHaveCount(0);
  });
});
