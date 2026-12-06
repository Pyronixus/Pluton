/**
 * Visual snapshots of the main screens in both themes.
 *   VISUAL=record  npx playwright test e2e/visual.spec.ts   → (re)write the reference images (e2e/.visual/)
 *   npx playwright test e2e/visual.spec.ts                   → compare against them, pixel by pixel
 * VISUAL_MAX_DIFF=<pixels> tolerates a number of differing pixels (default 0).
 * The references are local artefacts (not committed): record them on the commit you compare against.
 */
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { openNote, openRightPanel } from './helpers';

const DIR = path.join(__dirname, '.visual');
const RECORD = process.env.VISUAL === 'record';
const MAX_DIFF = Number(process.env.VISUAL_MAX_DIFF ?? 0);

const RICH = `---
title: Rich note
status: draft
priority: 3
tags: [demo, visual]
parent: "[[Project]]"
related: ["[[Beta]]"]
---
# Rich note

Some **bold**, *italic*, ==highlight== and \`inline code\` with a [[Beta]] link and a #demo tag.

## Lists
- first item
- [ ] open task
- [x] done task

> [!note] A callout
> Callouts keep their look.

| Col A | Col B |
| --- | --- |
| 1 | 2 |

\`\`\`ts
const answer: number = 42;
\`\`\`
`;

test.use({
  vaultFiles: {
    'Rich.md': RICH,
    'Beta.md': 'beta body #demo [[Rich]]',
    'Project.md': '---\nstatus: active\npriority: 9\n---\nproject home [[Rich]]',
    'Notes/Deep.md': 'deep note about the quick brown fox',
  },
  viewport: { width: 1280, height: 800 },
});

async function freeze(page: Page) {
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(2, 2);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => {}))); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
  await page.waitForTimeout(400);
}

async function shot(page: Page, name: string) {
  await freeze(page);
  // Capture until two consecutive frames are byte-identical (icon rasterisation can settle a frame late).
  let buf = await page.screenshot();
  for (let i = 0; i < 6; i++) { const next = await page.screenshot(); const same = next.equals(buf); buf = next; if (same) break; await page.waitForTimeout(150); }
  mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, `${name}.png`);
  if (RECORD || !existsSync(file)) {
    writeFileSync(file, buf);
    return;
  }
  const a = PNG.sync.read(readFileSync(file));
  const b = PNG.sync.read(buf);
  expect({ w: b.width, h: b.height }, `${name}: size`).toEqual({ w: a.width, h: a.height });
  const diff = new PNG({ width: a.width, height: a.height });
  const n = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold: 0.1 });
  if (n > MAX_DIFF) writeFileSync(path.join(DIR, `${name}.DIFF.png`), PNG.sync.write(diff));
  expect(n, `${name}: differing pixels`).toBeLessThanOrEqual(MAX_DIFF);
}

for (const theme of ['pluton', 'aube'] as const) {
  test(`screens (${theme})`, async ({ app }) => {
    const { page } = app;
    if (theme === 'aube') await page.locator('.ribbon button[title="Toggle theme"]').click();
    await page.evaluate(() => localStorage.setItem('pluton-table-view', JSON.stringify({ query: '', columns: ['title', 'status', 'priority'], sort: { key: 'title', dir: 'asc' } })));

    await openNote(page, 'Rich.md');
    await page.locator('.main-pane .cm-content').first().waitFor();
    await shot(page, `${theme}-editor-files`);

    await openRightPanel(page, 'Relations');
    await page.waitForTimeout(400);
    await shot(page, `${theme}-relations`);

    await page.locator('.ribbon button[title^="Search"]').click();
    await page.locator('.search-input').fill('quick -zzz');
    await page.waitForTimeout(600);
    await shot(page, `${theme}-search`);

    await page.keyboard.press('Control+Shift+y');
    await page.locator('.nova-table').waitFor();
    await shot(page, `${theme}-table`);

    await page.keyboard.press('Control+p');
    await page.locator('.modal-bg').waitFor();
    await shot(page, `${theme}-palette`);
    await page.keyboard.press('Escape');

    await page.locator('.ribbon > button').last().click();
    await page.locator('.modal-bg').waitFor();
    await page.getByText('Appearance', { exact: true }).first().click(); // (the vault tab shows a random temp path)
    await shot(page, `${theme}-settings`);
  });
}
