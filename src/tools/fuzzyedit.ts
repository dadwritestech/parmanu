/**
 * Fallbacks for the edit tool when `old` does not match the file exactly.
 * Small models often get indentation wrong (e.g. they mistake the padding of a
 * numbered view for indentation), so we retry ignoring leading and trailing
 * whitespace, and re-indent `new` to the file's real indentation.
 */

export type LooseResult = { kind: 'ok'; text: string } | { kind: 'many'; count: number } | { kind: 'none' };

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0];

function trimBlankEnds(lines: string[]): string[] {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
}

/** Replaces the one block of lines that equals `old` when whitespace at line ends is ignored. */
export function replaceIgnoringIndent(text: string, oldS: string, newS: string): LooseResult {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(eol);
  const want = trimBlankEnds(oldS.split(/\r?\n/));
  if (want.length === 0) return { kind: 'none' };
  const key = want.map((l) => l.trim());

  const starts: number[] = [];
  for (let i = 0; i + key.length <= lines.length; i++) {
    if (key.every((k, j) => lines[i + j].trim() === k)) starts.push(i);
  }
  if (starts.length === 0) return { kind: 'none' };
  if (starts.length > 1) return { kind: 'many', count: starts.length };

  const at = starts[0];
  // Each matched pair says what the model's indent for that line really is in the file.
  // Models are often wrong by a different amount at each level, so map indents per level, not by one shift.
  const map = new Map<string, string>();
  want.forEach((l, j) => {
    if (l.trim() && !map.has(indentOf(l))) map.set(indentOf(l), indentOf(lines[at + j]));
  });
  const keys = [...map.keys()].sort((a, b) => b.length - a.length);
  const reindented = trimBlankEnds(newS.split(/\r?\n/)).map((l) => {
    if (!l.trim()) return '';
    const ind = indentOf(l);
    // Deeper than any matched line: keep the extra part on top of the closest matched level.
    const k = keys.find((key) => ind.startsWith(key));
    return k === undefined ? map.get(keys[keys.length - 1])! + l.trimStart() : map.get(k)! + ind.slice(k.length) + l.trimStart();
  });
  lines.splice(at, key.length, ...reindented);
  return { kind: 'ok', text: lines.join(eol) };
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/** Dice coefficient over character bigrams, ignoring whitespace. 1 means equal. */
function similarity(a: string, b: string): number {
  const x = a.replace(/\s+/g, '');
  const y = b.replace(/\s+/g, '');
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const bx = bigrams(x);
  let shared = 0;
  for (const [g, n] of bigrams(y)) shared += Math.min(n, bx.get(g) ?? 0);
  return (2 * shared) / (x.length - 1 + (y.length - 1));
}

/** The file lines around the line most like the first line of `old`, numbered as `N| text`. Empty if nothing is close. */
export function nearestLines(text: string, oldS: string, context = 2): string {
  const lines = text.split(/\r?\n/);
  const first = trimBlankEnds(oldS.split(/\r?\n/))[0] ?? '';
  let best = -1;
  let bestScore = 0.3;
  lines.forEach((l, i) => {
    const s = similarity(first, l);
    if (s > bestScore) {
      best = i;
      bestScore = s;
    }
  });
  if (best < 0) return '';
  const from = Math.max(0, best - context);
  const to = Math.min(lines.length, best + context + 1);
  const width = String(to).length;
  return lines
    .slice(from, to)
    .map((l, i) => `${String(from + i + 1).padStart(width)}| ${l}`)
    .join('\n');
}
