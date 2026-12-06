import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(__dirname, '..');
const ICON_DIR = path.join(WEB, 'public/icons/ui');
const files = readdirSync(ICON_DIR).filter((f) => f.endsWith('.svg'));
const names = new Set(files.map((f) => f.slice(0, -4)));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}

describe('icon set', () => {
  it('every icon follows the house style: 24 grid, id="icon", stroke currentColor 1.75, round caps, no hard-coded colours/gradients/filters', () => {
    expect(files.length).toBeGreaterThanOrEqual(68);
    for (const f of files) {
      const svg = readFileSync(path.join(ICON_DIR, f), 'utf8');
      expect(svg, f).toMatch(/viewBox="0 0 24 24"/);
      expect(svg, f).toMatch(/id="icon"/);
      expect(svg, f).toMatch(/stroke="currentColor"/);
      expect(svg, f).toMatch(/stroke-width="1\.75"/);
      expect(svg, f).toMatch(/stroke-linecap="round"/);
      expect(svg, f).toMatch(/stroke-linejoin="round"/);
      expect(svg, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/); // themable: colour comes from CSS only
      expect(svg, f).not.toMatch(/<(linearGradient|radialGradient|filter|style|script|image)\b/i);
      expect(svg, f).not.toMatch(/\son\w+=/i);
    }
  });

  it('every icon name referenced in the code exists as a file (a missing one renders blank)', () => {
    const used = new Set<string>();
    for (const f of sources(path.join(WEB, 'src'))) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/<Icon[^>]*\bname=["']([a-z0-9-]+)["']/g)) used.add(m[1]);
      for (const m of s.matchAll(/\bicon:\s*["']([a-z0-9-]+)["']/g)) used.add(m[1]);
      for (const m of s.matchAll(/\bicon=["']([a-z0-9-]+)["']/g)) used.add(m[1]);
      for (const m of s.matchAll(/\?\s*["']([a-z0-9-]+)["']\s*:\s*["']([a-z0-9-]+)["']/g)) {
        // ternaries inside <Icon name={...}> (only count names that look like icons we ship or near-misses)
        if (/Icon/.test(s.slice(Math.max(0, m.index! - 80), m.index!))) {
          used.add(m[1]);
          used.add(m[2]);
        }
      }
    }
    const missing = [...used].filter((n) => !names.has(n));
    expect(missing).toEqual([]);
  });
});
