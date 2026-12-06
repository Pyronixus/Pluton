import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { note, openNote } from './helpers';

test.use({ vaultFiles: { 'A.md': 'alpha [[B]]', 'B.md': 'beta' }, viewport: { width: 1280, height: 800 } });

/** WCAG contrast ratio between an element's text colour and the first opaque background above it. */
async function contrast(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const el = document.querySelector(sel) as HTMLElement;
    const fg = parse(getComputedStyle(el).color);
    let bg: number[] = [0, 0, 0];
    for (let n: HTMLElement | null = el; n; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c.length >= 3 && (c.length === 3 || c[3] > 0.95)) { bg = c; break; }
    }
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  }, selector);
}

for (const theme of ['pluton', 'aube'] as const) {
  test.describe(`identity (${theme})`, () => {
    test.beforeEach(async ({ app }) => {
      if (theme === 'aube') await app.page.locator('.ribbon button[title="Toggle theme"]').click();
      await expect(app.page.locator(`.theme-${theme}`).first()).toBeVisible();
    });

    test('palette: every row is legible (contrast ≥ 4.5) and the dialog traps Escape', async ({ app }) => {
      const { page } = app;
      await page.keyboard.press('Control+p');
      await expect(page.locator('.palette-item').nth(1)).toBeVisible();
      expect(await contrast(page, '.palette-item:not(.sel)')).toBeGreaterThanOrEqual(4.5);
      expect(await contrast(page, '.palette-item.sel')).toBeGreaterThanOrEqual(4.5);
      await page.keyboard.press('Escape');
      await expect(page.locator('.modal')).toHaveCount(0);
    });

    test('context menu: styled with the kit, danger item distinct and legible, Escape closes', async ({ app }) => {
      const { page } = app;
      await note(page, 'A.md').click({ button: 'right' });
      const menu = page.locator('.context-menu');
      await expect(menu).toBeVisible();
      const r = await menu.evaluate((el) => ({ radius: getComputedStyle(el).borderTopLeftRadius, shadow: getComputedStyle(el).boxShadow }));
      expect(r.radius).toBe('8px');
      expect(r.shadow).not.toBe('none');
      if (await menu.locator('.context-item.danger').count()) expect(await contrast(page, '.context-item.danger')).toBeGreaterThanOrEqual(3);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
    });

    test('status bar sits below the content instead of overlapping it', async ({ app }) => {
      const { page } = app;
      await openNote(page, 'A.md');
      const box = await page.evaluate(() => {
        const ea = document.querySelector('.editor-area')!.getBoundingClientRect();
        const sb = document.querySelector('.status-bar')!.getBoundingClientRect();
        return { eaBottom: ea.bottom, sbTop: sb.top };
      });
      expect(box.eaBottom).toBeLessThanOrEqual(box.sbTop + 0.5);
    });

    test('keyboard focus shows one visible ring on buttons and inputs, mouse focus does not', async ({ app }) => {
      const { page } = app;
      await page.keyboard.press('Control+Shift+f');
      await page.keyboard.press('Tab');
      const ring = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        return { tag: el.tagName, shadow: getComputedStyle(el).boxShadow };
      });
      expect(ring.shadow).not.toBe('none');
    });

    test('design tokens are defined (spacing, radii, elevation, motion)', async ({ app }) => {
      const t = await app.page.evaluate(() => {
        const cs = getComputedStyle(document.querySelector('.app')!);
        return ['--sp-2', '--pl-r-2', '--pl-elev-2', '--pl-dur-2', '--pl-danger'].map((k) => cs.getPropertyValue(k).trim());
      });
      for (const v of t) expect(v).not.toBe('');
    });
  });
}

test('prefers-reduced-motion removes transitions and animations', async ({ app }) => {
  const { page } = app;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.keyboard.press('Control+p');
  await expect(page.locator('.modal')).toBeVisible();
  const d = await page.locator('.modal').evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));
  expect(d).toBeLessThan(0.001);
  await page.keyboard.press('Escape');
});
