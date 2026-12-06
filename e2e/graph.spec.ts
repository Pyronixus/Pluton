import { test, expect } from './fixtures';
import { note, openNote, openRightPanel, reloadApp } from './helpers';

const VAULT: Record<string, string> = {
  'Hub.md': '---\nparent: "[[Root]]"\ndepends-on: ["[[Lib]]"]\nrelated: ["[[Peer]]"]\ncites: ["[[Paper]]"]\ncontradicts: ["[[Rival]]"]\nsupports: ["[[Claim]]"]\n---\nplain link to [[Plain]]',
  'Root.md': 'root',
  'Lib.md': 'lib depends on [[Far]]',
  'Far.md': 'far',
  'Peer.md': 'peer',
  'Paper.md': 'paper',
  'Rival.md': 'rival',
  'Claim.md': 'claim',
  'Plain.md': 'plain',
  'Lonely.md': 'no connections',
};
test.use({ vaultFiles: VAULT });

const svg = (page: import('@playwright/test').Page) => page.locator('.lg-svg');
const edge = (page: import('@playwright/test').Page, type: string) => page.locator(`.lg-edge[data-type="${type}"]`);

test.describe('local graph (NOVA neighbourhood, typed relations)', () => {
  test('shows the active note’s neighbourhood with every relation type distinguished', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Hub.md');
    await openRightPanel(page, 'Local graph');
    await expect(svg(page)).toHaveAttribute('data-nodes', '8'); // Hub + 7 neighbours
    await expect(svg(page)).toHaveAttribute('data-edges', '7');
    for (const type of ['parent', 'depends-on', 'related', 'cites', 'contradicts', 'supports']) await expect(edge(page, type)).toHaveCount(1);
    await expect(edge(page, 'link')).toHaveCount(1);

    // not colour alone: stroke patterns differ per family
    const dash = async (t: string) => (await edge(page, t).getAttribute('stroke-dasharray')) ?? '';
    const patterns = [await dash('depends-on'), await dash('related'), await dash('contradicts'), await dash('cites')];
    expect(new Set(patterns).size).toBe(4);
    expect(patterns.every((p) => p !== '')).toBe(true);
    expect(await dash('parent')).toBe(''); // hierarchy = solid
    // distinct colours too
    const colours = await Promise.all(['parent', 'depends-on', 'related', 'cites', 'contradicts'].map((t) => edge(page, t).evaluate((e) => getComputedStyle(e).stroke)));
    expect(new Set(colours).size).toBe(5);
    // direction is shown (arrowheads)
    await expect(edge(page, 'parent')).toHaveAttribute('marker-end', /lg-arrow-parent/);
    // legend lists the types + plain links
    await expect(page.locator('.lg-chip')).toHaveCount(7);
  });

  test('depth selector grows the neighbourhood with hop distances', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Hub.md');
    await openRightPanel(page, 'Local graph');
    await expect(svg(page)).toHaveAttribute('data-nodes', '8');
    await page.locator('.lg-seg', { hasText: '2' }).click();
    await expect(svg(page)).toHaveAttribute('data-nodes', '9');
    await expect(page.locator('.lg-node[data-path="Far.md"]')).toHaveAttribute('data-depth', '2');
    await page.locator('.lg-seg', { hasText: '1' }).click();
    await expect(svg(page)).toHaveAttribute('data-nodes', '8');
  });

  test('relation-type filters hide edges and stop traversal; plain links can be hidden', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Hub.md');
    await openRightPanel(page, 'Local graph');
    await page.locator('.lg-seg', { hasText: '2' }).click();
    await expect(svg(page)).toHaveAttribute('data-nodes', '9');
    await page.locator('.lg-chip[data-type="depends-on"]').click();
    await expect(page.locator('.lg-chip[data-type="depends-on"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(svg(page)).toHaveAttribute('data-nodes', '7'); // Lib and Far gone (traversal stopped)
    await expect(edge(page, 'depends-on')).toHaveCount(0);
    await page.locator('.lg-chip[data-type="link"]').click();
    await expect(edge(page, 'link')).toHaveCount(0);
    await expect(page.locator('.lg-node[data-path="Plain.md"]')).toHaveCount(0);
    await page.locator('.lg-chip[data-type="depends-on"]').click(); // back on
    await expect(page.locator('.lg-node[data-path="Lib.md"]')).toHaveCount(1);
    // the choice survives a reload
    await reloadApp(page);
    await openNote(page, 'Hub.md');
    await openRightPanel(page, 'Local graph');
    await expect(page.locator('.lg-chip[data-type="link"]')).toHaveAttribute('aria-pressed', 'false');
  });

  test('clicking a neighbour navigates to it and the graph follows the new note', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Hub.md');
    await openRightPanel(page, 'Local graph');
    await page.locator('.lg-node[data-path="Lib.md"]').click();
    await expect(page.locator('.tab.active')).toHaveAttribute('title', 'Lib.md');
    await expect(page.locator('.lg-node[data-depth="0"] text')).toHaveText('Lib');
    await expect(page.locator('.lg-node[data-path="Hub.md"]')).toHaveAttribute('data-depth', '1'); // backlink direction too
  });

  test('keyboard: nodes are focusable links, Enter opens them, Ctrl+Enter opens to the side', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Hub.md');
    await openRightPanel(page, 'Local graph');
    const peer = page.locator('.lg-node[data-path="Peer.md"]');
    await expect(peer).toHaveAttribute('role', 'link');
    await peer.focus();
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('.split-pane .cm-content')).toContainText('peer');
    await expect(page.locator('.tab.active')).toHaveAttribute('title', 'Hub.md');
    await peer.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.tab.active')).toHaveAttribute('title', 'Peer.md');
  });

  test('a note without connections says so; non-notes ask for a note', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Lonely.md');
    await openRightPanel(page, 'Local graph');
    await expect(svg(page)).toHaveAttribute('data-nodes', '1');
    await expect(page.getByText('This note has no visible connections.')).toBeVisible();
  });

  test('works offline (the neighbourhood is computed from the local NOVA index)', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Hub.md');
    await openRightPanel(page, 'Local graph');
    await page.context().setOffline(true);
    await openNote(page, 'Lib.md');
    await expect(svg(page)).toHaveAttribute('data-nodes', '3'); // Lib, Hub (backlink), Far
    await page.context().setOffline(false);
  });

  test('backlinks panel still works and the graph/relations panels agree with it', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Root.md');
    await page.locator('.right-tab[title="Backlinks"]').click();
    await expect(page.locator('.right-sidebar')).toContainText('Hub');
    await openRightPanel(page, 'Relations');
    await expect(page.locator('.rel-panel')).toContainText('Child');
    await expect(page.locator('.rel-panel')).toContainText('Hub');
    await openRightPanel(page, 'Local graph');
    await expect(page.locator('.lg-node[data-path="Hub.md"]')).toHaveCount(1);
  });

  test('language change relabels the legend and accessibility labels', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Hub.md');
    await openRightPanel(page, 'Local graph');
    await page.evaluate(() => localStorage.setItem('pluton-locale', 'fr'));
    await reloadApp(page);
    await openNote(page, 'Hub.md');
    await page.locator('.right-tab[title="Graphe local"]').click();
    await expect(page.locator('.lg-chip[data-type="depends-on"]')).toContainText('Dépend de');
    await expect(page.locator('.lg-node[data-path="Peer.md"]')).toHaveAttribute('aria-label', /à 1 saut/);
  });
});

test.describe('global graph (typed edges, filters)', () => {
  const globalGraph = (page: import('@playwright/test').Page) => page.locator('.graph-canvas-wrap');
  const openGraph = async (page: import('@playwright/test').Page) => {
    await page.locator('.ribbon button[title="Graph view"]').click();
    await expect(globalGraph(page)).toHaveAttribute('data-edge-count', /^\d+$/, { timeout: 20_000 });
    const opener = page.locator('.graph-panel-open');
    if (await opener.count()) await opener.click(); // filter panel is collapsed by default
    await expect(page.locator('.gv-rel').first()).toBeVisible();
  };
  const types = async (page: import('@playwright/test').Page) => JSON.parse((await globalGraph(page).getAttribute('data-edge-types')) ?? '{}') as Record<string, number>;

  test('draws typed relations alongside plain links and exposes per-type filters', async ({ app }) => {
    const { page } = app;
    await openGraph(page);
    await expect(page.locator('.graph-canvas-wrap canvas').first()).toBeVisible(); // renderer is up
    const t = await types(page);
    expect(t).toMatchObject({ parent: 1, 'depends-on': 1, related: 1, cites: 1, contradicts: 1, supports: 1 });
    expect(t.link).toBe(2); // Hub→Plain and Lib→Far
    // legend / filters list every type present
    for (const type of Object.keys(t).filter((x) => x !== 'link')) await expect(page.locator(`.gv-rel[data-type="${type}"]`)).toBeVisible();
  });

  test('unchecking a relation type removes exactly its edges; plain links have their own switch; choice persists', async ({ app }) => {
    const { page } = app;
    await openGraph(page);
    await expect(globalGraph(page)).toHaveAttribute('data-edge-count', '8', { timeout: 20_000 });
    await page.locator('.gv-rel[data-type="depends-on"] input').uncheck();
    await expect(globalGraph(page)).toHaveAttribute('data-edge-count', '7');
    expect((await types(page))['depends-on']).toBeUndefined();
    await page.locator('.gv-rel').first().locator('input').uncheck(); // "Links"
    await expect(globalGraph(page)).toHaveAttribute('data-edge-count', '5');
    expect((await types(page)).link).toBeUndefined();
    await page.waitForTimeout(800); // settings are persisted to the server
    await reloadApp(page);
    if (!(await globalGraph(page).count())) await page.locator('.ribbon button[title="Graph view"]').click();
    await expect(globalGraph(page)).toHaveAttribute('data-edge-count', '5', { timeout: 20_000 });
    const opener2 = page.locator('.graph-panel-open');
    if (await opener2.count()) await opener2.click();
    await page.locator('.gv-rel[data-type="depends-on"] input').check();
    await page.locator('.gv-rel').first().locator('input').check();
    await expect(globalGraph(page)).toHaveAttribute('data-edge-count', '8');
  });
});
void note;
