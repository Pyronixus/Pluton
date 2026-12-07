import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../web/src/lib/locales');
const locales = ['en', 'fr', 'de', 'es', 'it', 'pt'];

function parseCatalog(source) {
  const entries = new Map();
  const keyPattern = /^\s*'([^']+)'\s*:\s*/gm;
  for (const match of source.matchAll(keyPattern)) {
    let i = match.index + match[0].length;
    const quote = source[i];
    if (quote !== "'" && quote !== '"') continue;
    const start = ++i;
    let escaped = false;
    for (; i < source.length; i++) {
      if (escaped) escaped = false;
      else if (source[i] === '\\') escaped = true;
      else if (source[i] === quote) break;
    }
    if (i < source.length) entries.set(match[1], source.slice(start, i));
  }
  return entries;
}

const catalogs = new Map(await Promise.all(locales.map(async (locale) => [
  locale,
  parseCatalog(await readFile(resolve(root, `${locale}.ts`), 'utf8')),
])));
const source = catalogs.get('en');
const errors = [];
const placeholders = (value) => [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

for (const locale of locales) {
  const catalog = catalogs.get(locale);
  for (const [key, value] of source) {
    const translated = catalog.get(key);
    if (translated === undefined) errors.push(`${locale}: missing ${key}`);
    else if (placeholders(value) !== placeholders(translated)) errors.push(`${locale}: placeholder mismatch for ${key}`);
  }
  for (const key of catalog.keys()) if (!source.has(key)) errors.push(`${locale}: unknown key ${key}`);
}

if (errors.length) {
  console.error(`Locale check failed (${errors.length} issue${errors.length === 1 ? '' : 's'}):\n${errors.join('\n')}`);
  process.exitCode = 1;
} else {
  console.log(`Locale check passed: ${source.size} keys aligned across ${locales.length} locales.`);
}
