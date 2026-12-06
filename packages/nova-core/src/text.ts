/**
 * Replace fenced code blocks and inline code with spaces (newlines kept), so the
 * result has the SAME length/offsets as the input but contains no code. Links, tags
 * and headings are extracted from the masked text so code samples never count.
 */
export function maskCode(text: string): string {
  const lines = text.split('\n');
  let fence: { ch: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line.replace(/\r$/, ''));
      const closes = m && m[1][0] === fence.ch && m[1].length >= fence.len;
      lines[i] = blank(line);
      if (closes) fence = null;
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = { ch: open[1][0], len: open[1].length };
      lines[i] = blank(line);
    }
  }
  // Inline code (single/multi-backtick spans) on the remaining text.
  return lines.join('\n').replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, (m) => blank(m));
}

function blank(s: string): string {
  return s.replace(/[^\n\r]/g, ' ');
}

/** Case-/extension-insensitive key for note names. */
export function stripNoteExt(p: string): string {
  return p.replace(/\.(md|markdown)$/i, '');
}

export function baseName(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

/** Deterministic, locale-independent string comparison (same on every runtime). */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
