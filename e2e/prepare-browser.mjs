// Resolves a Chromium for Playwright and records its path in e2e/.browser-path.
// Order: PLUTON_E2E_CHROMIUM env → Playwright's own browser (if installed) → npm binary (@sparticuz/chromium).
// The npm binary lets the suite run where downloads from the Playwright CDN are blocked.
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium as pw } from '@playwright/test';

const out = join(dirname(fileURLToPath(import.meta.url)), '.browser-path');
let chosen = process.env.PLUTON_E2E_CHROMIUM || '';
if (!chosen) {
  try {
    const p = pw.executablePath();
    if (p && existsSync(p)) chosen = ''; // standard Playwright browser present: no override needed
    else throw new Error('not installed');
  } catch {
    const { default: chromium } = await import('@sparticuz/chromium');
    chosen = await chromium.executablePath();
  }
}
writeFileSync(out, chosen);
console.log(chosen ? `e2e browser: ${chosen}` : 'e2e browser: Playwright default');
