/**
 * After the first green: calls the fix changed whose siblings in the same file it did not change. django-13212, gn4:
 * the fix passed `value` to the one-line `raise ValidationError(...)` sites and missed the multi-line ones in
 * DecimalValidator. A name that appears on both removed and added lines is a call the fix rewrote; its other
 * occurrences in that file are the places most likely to need the same change.
 */
const CALL = /\b([A-Za-z_]\w{3,})\s*\(/g;
const DEF = /^\s*(def|class|function|async\s+def)\b/;
const STOP = new Set(
  'print isinstance getattr setattr hasattr range list dict tuple super format join append extend items keys values split strip replace sorted enumerate open repr bool float type self len str int set'.split(
    ' ',
  ),
);

const names = (lines: string[]) => {
  const out = new Set<string>();
  for (const l of lines) {
    if (DEF.test(l)) continue;
    for (const m of l.matchAll(CALL)) if (!STOP.has(m[1])) out.add(m[1]);
  }
  return out;
};

export interface Siblings {
  file: string;
  name: string;
  changed: number;
  untouched: number[];
}

/** From `git diff -U0` output and a file reader: up to two rewritten calls with 1-20 untouched sites in the same file. */
export function siblingSites(diffU0: string, read: (path: string) => string | null): Siblings[] {
  const found: Siblings[] = [];
  for (const block of diffU0.split(/^diff --git /m).slice(1)) {
    const file = /^\+\+\+ b\/(.+)$/m.exec(block)?.[1];
    if (!file || /(^|\/)(tests?|testing)\/|(^|\/)test_[^/]*$|_test\.\w+$|\.(test|spec)\.\w+$/.test(file)) continue;
    const touched = new Set<number>();
    const removed: string[] = [];
    const added: string[] = [];
    let at = 0;
    for (const l of block.split('\n')) {
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
      if (h) {
        at = Number(h[1]);
        const n = h[2] === undefined ? 1 : Number(h[2]);
        for (let i = 0; i < n; i++) touched.add(at + i);
        continue;
      }
      if (l.startsWith('---') || l.startsWith('+++')) continue;
      if (l.startsWith('-')) removed.push(l.slice(1));
      else if (l.startsWith('+')) added.push(l.slice(1));
    }
    const both = [...names(removed)].filter((n) => names(added).has(n));
    if (!both.length) continue;
    const src = read(file);
    if (src === null) continue;
    const lines = src.replace(/\r/g, '').split('\n');
    for (const name of both) {
      const re = new RegExp(`\\b${name}\\s*\\(`);
      const untouched: number[] = [];
      let changed = 0;
      lines.forEach((l, i) => {
        if (!re.test(l) || DEF.test(l)) return;
        if (touched.has(i + 1)) changed++;
        else untouched.push(i + 1);
      });
      if (untouched.length >= 1 && untouched.length <= 20) found.push({ file, name, changed, untouched });
      if (found.length === 2) return found;
    }
  }
  return found;
}

export function siblingNote(s: Siblings[]): string {
  if (!s.length) return '';
  const parts = s.map(
    (x) =>
      `your change edits calls to \`${x.name}(\` in ${x.file} (${x.changed} place${x.changed === 1 ? '' : 's'}), and the same file has ${x.untouched.length} more you did not change: line${x.untouched.length > 1 ? 's' : ''} ${x.untouched.slice(0, 12).join(', ')}`,
  );
  return `\n\nBefore finishing: ${parts.join('; ')}. Look at each of them; if the task applies there too (including calls split over several lines), change them the same way.`;
}
