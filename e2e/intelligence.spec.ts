import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import type { Locator, Page } from '@playwright/test';
import { expectDisk, note, openNote, openRightPanel, reloadApp, setLanguage } from './helpers';

const body = (w: string) => Array.from({ length: 30 }, () => w).join(' ');
const VAULT: Record<string, string> = {
  'Quantum.md': `# Quantum\n${body('qubit entanglement superposition')}`,
  'Qubits.md': `# Qubits\n${body('qubit entanglement superposition')} gates`,
  'Lonely.md': `# Lonely\n${body('solitary hermit')}`,
  'Broken.md': 'links to [[Nowhere]] and some more words here',
  'Inbox/Seed.md': '# Seed\nseed note',
};
test.use({ vaultFiles: VAULT });

async function configureAi(page: Page, port: number, feature: string) {
  await page.locator('.ribbon > button').last().click();
  await page.locator('.settings-nav button').nth(3).click(); // Intelligence
  await page.locator('[data-testid="ai-master"]').click();
  await expect(page.locator('[data-testid="ai-master"]')).toBeChecked();
  const ollama = page.locator('[data-testid="ai-ollama"]');
  await ollama.locator('input.pl-input').nth(0).fill(`http://localhost:${port}`);
  await ollama.locator('input.pl-input').nth(1).fill('tiny');
  await ollama.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('[data-testid="ai-ollama-enabled"]').click();
  await expect(page.locator('[data-testid="ai-ollama-enabled"]')).toBeChecked();
  await page.locator(`[data-testid="ai-feature-${feature}"]`).selectOption('ollama');
  await page.keyboard.press('Escape');
}

const item = (page: Page, title: string) => page.locator('[data-testid="orbit-item"]', { hasText: title });

test.describe('Orbit on NOVA', () => {
  test('explains a suggestion, previews the link, writes only after confirmation, then hides it', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Quantum.md');
    await openRightPanel(page, 'Orbit');
    const q = item(page, 'Qubits');
    await expect(q).toBeVisible();
    await expect(q.locator('[role="meter"]')).toHaveAttribute('aria-valuenow', /^\d+$/);
    await expect(q.locator('.orbit-reasons')).toContainText('qubit');
    const before = app.read('Quantum.md');
    await q.getByRole('button', { name: 'Link', exact: true }).click();
    await expect(q.locator('.orbit-confirm pre')).toContainText('+ - [[Qubits]]');
    await page.waitForTimeout(1500); // autosave window: nothing may be written yet
    expect(app.read('Quantum.md')).toBe(before);
    await q.getByRole('button', { name: 'Add link' }).click();
    await expectDisk(app, 'Quantum.md', (s) => s.includes('## Related\n- [[Qubits]]'));
    await expect(item(page, 'Qubits')).toHaveCount(0);
  });

  test('ignore persists on the server and across reloads', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Quantum.md');
    await openRightPanel(page, 'Orbit');
    await item(page, 'Qubits').getByRole('button', { name: 'Ignore' }).click();
    await expect(item(page, 'Qubits')).toHaveCount(0);
    await expect.poll(() => app.exists('.pluton/intel-state.json')).toBe(true);
    expect(JSON.parse(app.read('.pluton/intel-state.json')).suggestions['link:Quantum.md>Qubits.md'].status).toBe('dismissed');
    await reloadApp(page);
    await openNote(page, 'Quantum.md');
    await openRightPanel(page, 'Orbit');
    await expect(page.locator('.orbit-empty')).toBeVisible();
    await expect(item(page, 'Qubits')).toHaveCount(0);
  });

  test('Rediscover tab brings back orphan notes with the reason', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Quantum.md');
    await openRightPanel(page, 'Orbit');
    const contextTab = page.getByRole('tab', { name: 'For this note' });
    const rediscoverTab = page.getByRole('tab', { name: 'Rediscover' });
    await contextTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(rediscoverTab).toBeFocused();
    await expect(rediscoverTab).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowLeft');
    await expect(contextTab).toBeFocused();
    await rediscoverTab.click();
    await expect(item(page, 'Lonely')).toBeVisible();
    await expect(item(page, 'Lonely').locator('.orbit-reasons')).toContainText('linked');
    await item(page, 'Lonely').getByRole('button', { name: 'Later' }).click();
    await expect(item(page, 'Lonely')).toHaveCount(0);
  });

  test('accepting a Rediscover suggestion previews the link, writes only after confirmation, and the note is no longer an orphan', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Quantum.md');
    await openRightPanel(page, 'Orbit');
    await page.getByRole('tab', { name: 'Rediscover' }).click();
    const l = item(page, 'Lonely');
    await expect(l.locator('.orbit-reasons')).toContainText('linked');
    const before = app.read('Quantum.md');
    await l.getByRole('button', { name: 'Link', exact: true }).click();
    await expect(l.locator('.orbit-confirm pre')).toContainText('+ - [[Lonely]]');
    await page.waitForTimeout(1500); // autosave window: nothing may be written yet
    expect(app.read('Quantum.md')).toBe(before);
    await l.getByRole('button', { name: 'Add link' }).click();
    await expectDisk(app, 'Quantum.md', (c) => c.includes('## Related\n- [[Lonely]]'));
    await expect(item(page, 'Lonely')).toHaveCount(0);
    await page.locator('[data-testid="ribbon-health"]').click();
    await expect(page.locator('[data-testid="health-item"][data-code="orphan-note"]', { hasText: 'Lonely' })).toHaveCount(0);
  });
});

test.describe('Vault health', () => {
  test('shows a score and explained issues; ignoring persists; still works offline', async ({ app }) => {
    const { page } = app;
    await page.locator('[data-testid="ribbon-health"]').click();
    await expect(page.locator('[data-testid="health-score"]')).toBeVisible();
    const broken = page.locator('[data-testid="health-item"][data-code="broken-link"]');
    await expect(broken).toContainText('Nowhere');
    await expect(page.locator('[data-testid="health-item"][data-code="orphan-note"]').first()).toBeVisible();
    // offline: the browser index answers
    await page.context().setOffline(true);
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(broken).toBeVisible();
    await page.context().setOffline(false);
    await broken.getByRole('button', { name: 'Ignore' }).click();
    await expect(broken).toHaveCount(0);
    await expect.poll(() => app.exists('.pluton/intel-state.json')).toBe(true);
    await reloadApp(page);
    await page.locator('[data-testid="ribbon-health"]').click();
    await expect(page.locator('[data-testid="health-item"][data-code="broken-link"]')).toHaveCount(0);
    await page.getByText('Restore ignored issues').click();
    await expect(broken).toBeVisible();
  });

  test('is translated when the language changes', async ({ app }) => {
    const { page } = app;
    await setLanguage(page, 'fr');
    await page.locator('[data-testid="ribbon-health"]').click();
    await expect(page.locator('.sidebar .nav-title')).toHaveText('Santé du coffre');
    await expect(page.locator('[data-testid="health-item"][data-code="broken-link"]')).toContainText('Lien vers une note introuvable');
    await page.locator('[data-testid="ribbon-workflows"]').click();
    await expect(page.locator('.sidebar .nav-title')).toHaveText('Automatisations');
    await setLanguage(page, '');
  });
});

test.describe('Automations', () => {
  test('create in the UI, preview, confirm, see history, undo', async ({ app }) => {
    const { page } = app;
    await page.locator('[data-testid="ribbon-workflows"]').click();
    await page.locator('[data-testid="wf-new"]').click();
    await page.locator('[data-testid="wf-id"]').fill('tag-all');
    await page.locator('[data-testid="wf-name"]').fill('Tag everything');
    // replace the default notice action by an add-tag action
    await page.locator('.wf-block-head select').first().selectOption('add-tag');
    await page.locator('.wf-block input.pl-input').first().fill('reviewed');
    await page.locator('[data-testid="wf-save"]').click();
    await expect(page.locator('[data-testid="wf-item"]')).toContainText('Tag everything');
    expect(JSON.parse(app.read('.pluton/workflows/tag-all.json'))).toMatchObject({ schema: 1, id: 'tag-all', enabled: false, revision: 1 });

    await page.locator('[data-testid="wf-item"]').getByRole('button', { name: 'Run…' }).click();
    await page.locator('[data-testid="wf-preview"]').click();
    await expect(page.locator('.wf-modal')).toContainText('Will change');
    await expect(page.locator('.wf-diff').first()).toContainText('+ tags: [reviewed]');
    expect(app.read('Lonely.md')).not.toContain('reviewed'); // preview wrote nothing
    await page.locator('[data-testid="wf-confirm"]').click();
    await expectDisk(app, 'Lonely.md', (s) => s.includes('tags: [reviewed]'));

    await page.locator('[data-testid="wf-tab-history"]').click();
    const run = page.locator('[data-testid="wf-run"]').first();
    await expect(run).toContainText('Tag everything');
    await run.getByRole('button', { name: 'Undo' }).click();
    await expectDisk(app, 'Lonely.md', (s) => !s.includes('reviewed'));
    await expect(run).toContainText('Undone');
  });

  test('an event workflow only proposes; nothing changes until Apply', async ({ app }) => {
    const { page } = app;
    const r = await page.request.put(`${app.url}/api/workflows/inbox-tag`, {
      data: { schema: 1, id: 'inbox-tag', name: 'Tag inbox', enabled: true, trigger: { type: 'note-created', folder: 'Inbox' }, conditions: [], actions: [{ type: 'add-tag', tag: 'to-process' }] },
    });
    expect(r.ok()).toBeTruthy();
    app.write('Inbox/Fresh.md', '# Fresh\nnew thought');
    await expect(page.locator('[data-testid="ribbon-badge"]')).toHaveText('1', { timeout: 20_000 });
    await page.locator('[data-testid="ribbon-workflows"]').click();
    await page.locator('[data-testid="wf-tab-inbox"]').click();
    await expect(page.locator('[data-testid="wf-proposal"]')).toContainText('Inbox/Fresh.md');
    expect(app.read('Inbox/Fresh.md')).toBe('# Fresh\nnew thought');
    await page.locator('[data-testid="wf-approve"]').click();
    await expectDisk(app, 'Inbox/Fresh.md', (s) => s.includes('tags: [to-process]'));
    await expect(page.locator('[data-testid="ribbon-badge"]')).toHaveCount(0);
  });

  test('invalid definitions are refused with a precise error; destructive actions do not exist', async ({ app }) => {
    const { page } = app;
    await page.locator('[data-testid="ribbon-workflows"]').click();
    await page.locator('[data-testid="wf-new"]').click();
    await page.getByRole('tab', { name: 'JSON' }).click();
    await page.locator('.wf-json').fill(JSON.stringify({ schema: 1, id: 'evil', name: 'x', trigger: { type: 'manual' }, actions: [{ type: 'delete-note' }] }));
    await page.locator('[data-testid="wf-save"]').click();
    await expect(page.locator('.wf-errors')).toContainText('actions[0].type');
    expect(app.exists('.pluton/workflows/evil.json')).toBe(false);
  });

  const wfDef = (o: Record<string, unknown> = {}) => ({ schema: 1, id: 'wf-x', name: 'Original', enabled: false, trigger: { type: 'manual' }, conditions: [], actions: [{ type: 'notice', message: '{{title}}' }], ...o });

  test('editing an existing workflow bumps its revision; a stale editor is refused and overwrites nothing', async ({ app }) => {
    const { page } = app;
    expect((await page.request.put(`${app.url}/api/workflows/wf-x`, { data: wfDef() })).ok()).toBeTruthy();
    await page.locator('[data-testid="ribbon-workflows"]').click();
    await expect(page.locator('[data-testid="wf-item"]', { hasText: 'Original' })).toContainText('Revision 1');
    await page.locator('[data-testid="wf-item"]', { hasText: 'Original' }).getByRole('button', { name: 'Edit' }).click();
    await page.locator('[data-testid="wf-name"]').fill('Renamed');
    await page.locator('[data-testid="wf-save"]').click();
    const renamed = page.locator('[data-testid="wf-item"]', { hasText: 'Renamed' });
    await expect(renamed).toContainText('Revision 2');
    expect(JSON.parse(app.read('.pluton/workflows/wf-x.json'))).toMatchObject({ name: 'Renamed', revision: 2, enabled: false });

    await renamed.getByRole('button', { name: 'Edit' }).click();
    await page.locator('[data-testid="wf-name"]').fill('Stale edit');
    const other = await page.request.put(`${app.url}/api/workflows/wf-x?ifRevision=2`, { data: wfDef({ name: 'Changed elsewhere' }) });
    expect(other.ok()).toBeTruthy();
    await page.locator('[data-testid="wf-save"]').click();
    await expect(page.locator('.wf-errors')).toContainText('changed elsewhere');
    expect(JSON.parse(app.read('.pluton/workflows/wf-x.json'))).toMatchObject({ name: 'Changed elsewhere', revision: 3 });
  });

  test('disabling a workflow persists across reloads and stops its event proposals', async ({ app }) => {
    const { page } = app;
    const ev = (id: string, name: string) => ({ schema: 1, id, name, enabled: true, trigger: { type: 'note-created', folder: 'Inbox' }, conditions: [], actions: [{ type: 'add-tag', tag: 'seen' }] });
    for (const d of [ev('off-me', 'Off me'), ev('control', 'Control')]) expect((await page.request.put(`${app.url}/api/workflows/${d.id}`, { data: d })).ok()).toBeTruthy();
    await page.locator('[data-testid="ribbon-workflows"]').click();
    const sw = page.getByRole('checkbox', { name: 'Enabled: Off me' });
    await expect(sw).toBeChecked();
    await sw.click(); // controlled: flips only after the server round-trip
    await expect(sw).not.toBeChecked();
    await expectDisk(app, '.pluton/workflows/off-me.json', (c) => JSON.parse(c).enabled === false && JSON.parse(c).revision === 2);
    await reloadApp(page);
    await page.locator('[data-testid="ribbon-workflows"]').click();
    await expect(page.getByRole('checkbox', { name: 'Enabled: Off me' })).not.toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Enabled: Control' })).toBeChecked();

    // the still-enabled control workflow proves the event was processed; the disabled one must stay silent
    app.write('Inbox/Fresh2.md', '# Fresh2\nanother thought');
    const proposals = async () => ((await (await page.request.get(`${app.url}/api/workflows/proposals`)).json()).proposals as { workflowId: string }[]).map((p) => p.workflowId);
    await expect.poll(proposals, { timeout: 20_000 }).toContain('control');
    expect(await proposals()).not.toContain('off-me');
  });
});

test.describe('AI providers (optional, off by default)', () => {
  let mock: Server;
  let hits: { url: string; body: string }[] = [];
  let port = 0;
  let chat = { status: 200, content: 'Both notes are about qubits.' };
  test.beforeEach(async () => {
    hits = [];
    chat = { status: 200, content: 'Both notes are about qubits.' };
    mock = createServer((req, res) => {
      let b = '';
      req.on('data', (d) => (b += d));
      req.on('end', () => {
        hits.push({ url: req.url ?? '', body: b });
        res.setHeader('content-type', 'application/json');
        if (req.url === '/api/embed') {
          const input: string[] = JSON.parse(b).input;
          return void res.end(JSON.stringify({ embeddings: input.map((t) => [/qubit/i.test(t) ? 1 : 0, 1, 0.5]) }));
        }
        res.statusCode = chat.status;
        res.end(JSON.stringify({ message: { content: chat.content } }));
      });
    });
    await new Promise<void>((r) => mock.listen(0, 'localhost', r));
    port = (mock.address() as AddressInfo).port;
  });
  test.afterEach(() => new Promise<void>((r) => mock.close(() => r())));

  test('everything is off by default and the API refuses without consent', async ({ app }) => {
    const { page } = app;
    const cfg = await (await page.request.get(`${app.url}/api/intel/ai/config`)).json();
    expect(cfg.enabled).toBe(false);
    expect(cfg.providers.ollama.enabled || cfg.providers.openai.enabled).toBe(false);
    const r = await page.request.post(`${app.url}/api/intel/ai/explain`, { data: { from: 'Quantum.md', to: 'Qubits.md' } });
    expect(r.status()).toBe(409);
    // a remote provider without consent is refused before anything is sent
    await page.request.put(`${app.url}/api/intel/ai/config`, { data: { enabled: true, providers: { openai: { enabled: true, model: 'm', baseUrl: 'https://llm.invalid/v1' } }, features: { 'suggest.explain': { provider: 'openai' } } } });
    const denied = await page.request.post(`${app.url}/api/intel/ai/explain`, { data: { from: 'Quantum.md', to: 'Qubits.md' } });
    expect(denied.status()).toBe(403);
    expect((await denied.json()).code).toBe('consent-required');
    expect(hits).toHaveLength(0);
  });

  test('local provider configured in Settings powers “Explain with AI”; the journal lists it without content', async ({ app }) => {
    const { page } = app;
    await page.locator('.ribbon > button').last().click();
    await page.locator('.settings-nav button').nth(3).click(); // Intelligence
    await expect(page.locator('[data-testid="ai-master"]')).not.toBeChecked();
    await expect(page.locator('[data-testid="ai-ollama-enabled"]')).not.toBeChecked();
    await expect(page.locator('[data-testid="ai-openai-enabled"]')).not.toBeChecked();
    await expect(page.locator('[data-testid="ai-openai-consent"]')).toBeVisible(); // remote → consent box
    await expect(page.locator('[data-testid="ai-ollama-consent"]')).toHaveCount(0); // loopback → none
    await page.locator('[data-testid="ai-master"]').click();
    await expect(page.locator('[data-testid="ai-master"]')).toBeChecked();
    const ollama = page.locator('[data-testid="ai-ollama"]');
    await ollama.locator('input.pl-input').nth(0).fill(`http://localhost:${port}`);
    await ollama.locator('input.pl-input').nth(1).fill('tiny');
    await ollama.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('[data-testid="ai-ollama-enabled"]').click();
    await expect(page.locator('[data-testid="ai-ollama-enabled"]')).toBeChecked();
    await page.locator('[data-testid="ai-feature-suggest.explain"]').selectOption('ollama');
    await page.keyboard.press('Escape');

    await openNote(page, 'Quantum.md');
    await openRightPanel(page, 'Orbit');
    const q = item(page, 'Qubits');
    await q.getByRole('button', { name: 'Explain with AI' }).click();
    await expect(q.locator('.orbit-ai')).toContainText('Both notes are about qubits.');
    expect(hits[0].url).toBe('/api/chat');
    expect(hits[0].body).toContain('qubit');

    await page.locator('.ribbon > button').last().click();
    await page.locator('.settings-nav button').nth(3).click();
    const log = page.locator('[data-testid="ai-journal"]');
    await expect(log).toContainText('stayed local');
    await expect(log).not.toContainText('qubit entanglement');
    // switching the master switch off stops everything
    await page.locator('[data-testid="ai-master"]').uncheck();
    const off = await page.request.post(`${app.url}/api/intel/ai/explain`, { data: { from: 'Quantum.md', to: 'Qubits.md' } });
    expect(off.status()).toBe(409);
    expect(hits).toHaveLength(1);
  });
  test('exports the complete journal as JSON and JSONL, protects downloads, and requires clearing confirmation', async ({ app, browser }) => {
    const { page } = app;
    await page.request.put(`${app.url}/api/intel/ai/config`, {
      data: {
        enabled: true,
        providers: { ollama: { enabled: true, model: 'c9-model', baseUrl: `http://localhost:${port}` } },
        features: { 'suggest.explain': { provider: 'ollama' } },
      },
    });
    const run = await page.request.post(`${app.url}/api/intel/ai/explain`, { data: { from: 'Quantum.md', to: 'Qubits.md', lang: 'en' } });
    expect(run.status()).toBe(200);

    const unauthorized = await browser.newContext();
    const denied = await unauthorized.request.get(`${app.url}/api/intel/ai/journal/export?format=json`);
    expect(denied.status()).toBe(401);
    await unauthorized.close();

    await page.locator('.ribbon > button').last().click();
    await page.locator('.settings-nav button').nth(3).click();
    await expect(page.locator('[data-testid="ai-journal"]')).toContainText('c9-model');
    await expect(page.locator('[data-testid="ai-journal"]')).not.toContainText('qubit entanglement');

    const jsonDownloadPromise = page.waitForEvent('download');
    await page.locator('[data-testid="ai-export-json"]').click();
    const jsonDownload = await jsonDownloadPromise;
    expect(jsonDownload.suggestedFilename()).toBe('pluton-ai-journal.json');
    const jsonText = readFileSync((await jsonDownload.path())!, 'utf8');
    const json = JSON.parse(jsonText);
    expect(json.format).toBe('pluton-ai-journal');
    expect(json.entries).toHaveLength(1);
    expect(json.entries[0]).toMatchObject({ feature: 'suggest.explain', provider: 'ollama', model: 'c9-model', ok: true });
    expect(jsonText).not.toContain('qubit entanglement');
    expect(jsonText).not.toContain('sk-secret');

    const jsonlDownloadPromise = page.waitForEvent('download');
    await page.locator('[data-testid="ai-export-jsonl"]').click();
    const jsonlDownload = await jsonlDownloadPromise;
    expect(jsonlDownload.suggestedFilename()).toBe('pluton-ai-journal.jsonl');
    const jsonlText = readFileSync((await jsonlDownload.path())!, 'utf8');
    const lines = jsonlText.trim().split('\n').map((line) => JSON.parse(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ provider: 'ollama', model: 'c9-model', ms: expect.any(Number) });
    expect(jsonlText).not.toContain('qubit entanglement');

    page.once('dialog', (dialog) => void dialog.dismiss());
    await page.locator('[data-testid="ai-journal-clear"]').click();
    await expect(page.locator('[data-testid="ai-journal"]')).toContainText('c9-model');
    page.once('dialog', (dialog) => void dialog.accept());
    await page.locator('[data-testid="ai-journal-clear"]').click();
    await expect(page.locator('[data-testid="ai-journal"] li')).toHaveCount(0);
  });

  test('semantic ranking in Orbit only appears when allowed, and sends excerpts only to the configured provider', async ({ app }) => {
    const { page } = app;
    await openNote(page, 'Quantum.md');
    await openRightPanel(page, 'Orbit');
    await expect(page.locator('[data-testid="orbit-rerank"]')).toHaveCount(0); // off by default
    await page.request.put(`${app.url}/api/intel/ai/config`, { data: { enabled: true, providers: { ollama: { enabled: true, baseUrl: `http://localhost:${port}`, embedModel: 'e' } }, features: { 'suggest.embeddings': { provider: 'ollama' } } } });
    await openRightPanel(page, 'Backlinks'); // leave and come back: Orbit reloads the AI config on mount
    await openRightPanel(page, 'Orbit');
    await page.locator('[data-testid="orbit-rerank"]').click();
    await expect(item(page, 'Qubits')).toBeVisible();
    await expect(page.locator('[data-testid="orbit-item"]').first().locator('.orbit-why')).toContainText(/semantic|sémant/i);
    expect(hits.some((h) => h.url === '/api/embed')).toBe(true);
    expect(hits.every((h) => h.url === '/api/embed')).toBe(true);
  });

  test.describe('Check with AI in Vault health', () => {
    test.use({ vaultFiles: { ...VAULT, 'A/Same.md': '# Same\nalpha apples orchard', 'B/Same.md': '# Same\nbeta bicycles garage' } });
    const dup = (page: Page) => page.locator('[data-testid="health-item"][data-code="duplicate-title"]');
    const reopenHealth = async (page: Page) => {
      await page.locator('[data-testid="ribbon-workflows"]').click();
      await page.locator('[data-testid="ribbon-health"]').click();
    };

    test('hidden until allowed; then shows the verdict and sends only the two excerpts to the local provider', async ({ app }) => {
      const { page } = app;
      chat.content = 'VERDICT: duplicate\nREASON: Same title, nearly the same subject.';
      await page.locator('[data-testid="ribbon-health"]').click();
      await expect(dup(page)).toBeVisible();
      await expect(dup(page).getByRole('button', { name: 'Check with AI' })).toHaveCount(0);
      await configureAi(page, port, 'health.review');
      await reopenHealth(page);
      await expect(dup(page)).toBeVisible();
      expect(hits).toHaveLength(0); // nothing sent before the user asks
      await dup(page).getByRole('button', { name: 'Check with AI' }).click();
      await expect(dup(page).locator('.orbit-ai')).toContainText('AI: duplicates');
      await expect(dup(page).locator('.orbit-ai')).toContainText('nearly the same subject');
      await expect(dup(page).getByRole('button', { name: 'Check with AI' })).toHaveCount(0);
      expect(hits.map((h) => h.url)).toEqual(['/api/chat']);
      expect(hits[0].body).toContain('alpha');
      expect(hits[0].body).toContain('beta');
      expect(hits[0].body).not.toContain('qubit');
    });

    test('a provider failure is shown as a translated message without leaking provider details', async ({ app }) => {
      const { page } = app;
      chat.status = 500;
      await configureAi(page, port, 'health.review');
      await page.locator('[data-testid="ribbon-health"]').click();
      await dup(page).getByRole('button', { name: 'Check with AI' }).click();
      await expect(dup(page).locator('.orbit-ai')).toContainText('The provider is unavailable.');
      await expect(dup(page)).not.toContainText('500');
      expect(hits).toHaveLength(1);
    });
  });
});

test.describe('themes', () => {
  const lum = (rgb: string) => {
    const [r, g, b] = (rgb.match(/[\d.]+/g) ?? ['0', '0', '0']).slice(0, 3).map((v) => { const c = Number(v) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

  for (const mode of ['dark', 'light'] as const) {
    test(`panels stay readable in the ${mode} theme`, async ({ app }) => {
      const { page } = app;
      if (mode === 'light') await page.locator('.ribbon button[title="Toggle theme"]').click();
      await expect(page.locator(`.theme-${mode === 'dark' ? 'pluton' : 'aube'}`).first()).toBeVisible();
      await page.locator('[data-testid="ribbon-health"]').click();
      const msg = page.locator('.health-msg').first();
      await expect(msg).toBeVisible();
      const c = await msg.evaluate((el) => { const s = getComputedStyle(el); let bg = ''; for (let n: Element | null = el; n; n = n.parentElement) { const v = getComputedStyle(n).backgroundColor; if (v && !/rgba\(0, 0, 0, 0\)|transparent/.test(v)) { bg = v; break; } } return { fg: s.color, bg }; });
      expect(ratio(c.fg, c.bg)).toBeGreaterThanOrEqual(4.5);
      await page.locator('[data-testid="ribbon-workflows"]').click();
      const safety = page.locator('.wf-safety');
      const c2 = await safety.evaluate((el) => { let bg = ''; for (let n: Element | null = el; n; n = n.parentElement) { const v = getComputedStyle(n).backgroundColor; if (v && !/rgba\(0, 0, 0, 0\)|transparent/.test(v)) { bg = v; break; } } return { fg: getComputedStyle(el).color, bg }; });
      expect(ratio(c2.fg, c2.bg)).toBeGreaterThanOrEqual(4.5);
      void note;
    });

    const readable = async (l: Locator) => {
      await expect(l.first()).toBeVisible();
      // composite translucent backgrounds (and a translucent text colour) over their ancestors before measuring
      const c = await l.first().evaluate((el) => {
        const parse = (v: string) => { const m = v.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]; return [m[0], m[1], m[2], m[3] ?? 1]; };
        const layers: number[][] = [];
        for (let n: Element | null = el; n; n = n.parentElement) { const [r, g, b2, a] = parse(getComputedStyle(n).backgroundColor); if (a > 0) layers.push([r, g, b2, a]); if (a >= 1) break; }
        let base = [255, 255, 255];
        for (const [r, g, b2, a] of layers.reverse()) base = [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b2 * a + base[2] * (1 - a)];
        const [fr, fgc, fb, fa] = parse(getComputedStyle(el).color);
        const fgm = [fr * fa + base[0] * (1 - fa), fgc * fa + base[1] * (1 - fa), fb * fa + base[2] * (1 - fa)];
        const css = (x: number[]) => `rgb(${x.map((v) => Math.round(v)).join(', ')})`;
        return { fg: css(fgm), bg: css(base) };
      });
      expect(ratio(c.fg, c.bg), `${l} (${c.fg} on ${c.bg})`).toBeGreaterThanOrEqual(4.5);
    };

    test(`workflow editor is readable in the ${mode} theme`, async ({ app }) => {
      const { page } = app;
      if (mode === 'light') await page.locator('.ribbon button[title="Toggle theme"]').click();
      await expect(page.locator(`.theme-${mode === 'dark' ? 'pluton' : 'aube'}`).first()).toBeVisible();
      await page.locator('[data-testid="ribbon-workflows"]').click();
      await page.locator('[data-testid="wf-new"]').click();
      const m = page.locator('.wf-modal');
      for (const l of [m.locator('.wf-field').first(), m.locator('[data-testid="wf-name"]'), m.locator('[data-testid="wf-trigger"]'), m.locator('.wf-block-head select').first(), m.locator('[data-testid="wf-save"]'), m.locator('.pl-tabs [aria-selected="true"]')]) await readable(l);
    });

    test(`workflow revisions dialog is readable in the ${mode} theme`, async ({ app }) => {
      const { page } = app;
      const d = (name: string, extra: Record<string, unknown> = {}) => ({ schema: 1, id: 'wf-t', name, enabled: false, trigger: { type: 'manual' }, conditions: [], actions: [{ type: 'add-tag', tag: 'a' }], ...extra });
      expect((await page.request.put(`${app.url}/api/workflows/wf-t`, { data: d('Old name') })).ok()).toBeTruthy();
      expect((await page.request.put(`${app.url}/api/workflows/wf-t?ifRevision=1`, { data: d('New name', { actions: [{ type: 'add-tag', tag: 'b' }] }) })).ok()).toBeTruthy();
      if (mode === 'light') await page.locator('.ribbon button[title="Toggle theme"]').click();
      await expect(page.locator(`.theme-${mode === 'dark' ? 'pluton' : 'aube'}`).first()).toBeVisible();
      await page.locator('[data-testid="ribbon-workflows"]').click();
      await page.locator('[data-testid="wf-item"]', { hasText: 'New name' }).locator('[data-testid="wf-versions-btn"]').click();
      const m = page.locator('[data-testid="wf-versions"]');
      await m.locator('[data-testid="wf-ver-item"] button').first().click();
      for (const l of [m.locator('h4'), m.locator('[data-testid="wf-ver-current"] strong'), m.locator('[data-testid="wf-ver-current"] .pl-chip'), m.locator('[data-testid="wf-ver-current"] .orbit-reasons'), m.locator('[data-testid="wf-ver-item"] button strong'), m.locator('[data-testid="wf-ver-item"] .orbit-reasons'), m.locator('[data-testid="wf-ver-diff"] strong'), m.locator('[data-testid="wf-ver-diff"] .wf-diff').first(), m.locator('[data-testid="wf-ver-restore"]'), m.getByRole('button', { name: 'Close' })]) await readable(l);
    });

    test(`Intelligence settings are readable in the ${mode} theme`, async ({ app }) => {
      const { page } = app;
      if (mode === 'light') await page.locator('.ribbon button[title="Toggle theme"]').click();
      await expect(page.locator(`.theme-${mode === 'dark' ? 'pluton' : 'aube'}`).first()).toBeVisible();
      await page.locator('.ribbon > button').last().click();
      await page.locator('.settings-nav button').nth(3).click();
      for (const id of ['ai-ollama-scope', 'ai-openai-scope']) await readable(page.locator(`[data-testid="${id}"]`));
      await readable(page.locator('[data-testid="ai-ollama"] .wf-switch'));
      await readable(page.locator('[data-testid="ai-ollama"] input.pl-input'));
      await readable(page.locator('[data-testid="ai-openai-consent"]').locator('xpath=ancestor::label[1]'));
    });
  }
});
