import { expect, type Page } from '@playwright/test';
import type { App } from './fixtures';

export const note = (page: Page, name: string) => page.locator(`.tree-row[data-path="${name}"]`);

/** Open a note from the file tree and wait for the editor. */
export async function openNote(page: Page, path: string) {
  await note(page, path).click();
  await expect(page.locator('.tab.active')).toHaveAttribute('title', path);
  await page.locator('.main-pane .cm-content').first().waitFor();
}

/** Focus the given editor pane and put the caret at the very end of the document. */
export async function typeAtEnd(page: Page, pane: 'main' | 'split', text: string) {
  const content = page.locator(`.${pane}-pane .cm-content`).first();
  await content.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
}

/** Poll the real file on disk until it satisfies `check` (autosave debounce + write). */
export async function expectDisk(app: App, rel: string, check: (s: string) => boolean, timeout = 15_000) {
  await expect
    .poll(() => (app.exists(rel) ? check(app.read(rel)) : false), { timeout, message: `disk content of ${rel}` })
    .toBe(true);
}

export async function openRightPanel(page: Page, title: string) {
  await page.locator(`.right-tab[title="${title}"]`).click();
}

const APPEARANCE = /^(Appearance|Apparence|Apariencia|Darstellung|Aspetto|Aparência)$/;

/** Open Settings → Appearance and choose a language ('' = automatic). Selectors do not depend on the UI language. */
export async function setLanguage(page: Page, value: string) {
  await page.locator('.ribbon > button').last().click(); // Settings is the last ribbon button
  await page.getByText(APPEARANCE).first().click();
  await page.locator('select', { has: page.locator('option[value="fr"]') }).selectOption(value);
  await page.keyboard.press('Escape'); // closes the select popup / returns focus
  await page.keyboard.press('Escape'); // closes the modal
  await page.waitForTimeout(150);
}

/** Table header button by visible column text. */
export const tableHeader = (page: Page, text: string) => page.locator('.nova-table th', { hasText: text }).locator('.th-btn');

/** Reload and wait until the shell, key handlers and vault index are ready again. */
export async function reloadApp(page: Page) {
  await page.reload();
  await page.locator('.sidebar').waitFor();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400); // uistate + index hydration
}

/** Open a vault note in the side editor through the file-tree context menu. */
export async function openToSide(page: Page, path: string) {
  await note(page, path).click({ button: 'right' });
  await page.getByText('Open to the right', { exact: true }).click();
  await page.locator('.split-pane .cm-content').first().waitFor();
}

export const paneText = (page: Page, pane: 'main' | 'split') => page.locator(`.${pane}-pane .cm-content`).first().innerText();
