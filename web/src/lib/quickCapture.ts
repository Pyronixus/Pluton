const pad = (n: number) => String(n).padStart(2, '0');

/** Format a captured thought as a timestamped Markdown list item. */
export function formatEntry(text: string, now: Date, sourcePath?: string): string {
  const [first, ...rest] = text.trim().split(/\r?\n/);
  const head = `- ${pad(now.getHours())}:${pad(now.getMinutes())} ${first}`;
  const lines = [head, ...rest.map((line) => (line.trim() ? `  ${line}` : ''))];
  if (sourcePath) {
    const target = sourcePath.replace(/\.(md|markdown)$/i, '');
    lines.push(`  ↳ [[${target}]]`);
  }
  return lines.join('\n');
}
