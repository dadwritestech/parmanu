/**
 * Fallbacks for the edit tool when `old` does not match the file exactly.
 * Small models often get indentation wrong (e.g. they mistake the padding of a
 * numbered view for indentation), so we retry ignoring leading and trailing
 * whitespace, and re-indent `new` to the file's real indentation.
 */

import { numbered } from './numbered';

export type LooseResult = { kind: 'ok'; text: string } | { kind: 'many'; count: number } | { kind: 'none' };

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0];

function trimBlankEnds(lines: string[]): string[] {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
}

/**
 * True when `old` is one line with less indentation than the file gives it. It is found in the file as plain text, but
 * swapping it in as it stands would leave every line after the first too shallow.
 */
export function startsInsideIndent(text: string, old: string): boolean {
  if (!/^[ \t]/.test(old) || /\n[\s\S]*\S/.test(old)) return false;
  const at = text.indexOf(old);
  return /[ \t]$/.test(text.slice(0, at)) && !text.slice(text.lastIndexOf('\n', at - 1) + 1, at).trim();
}

/** The file's indentation step in spaces: the most common increase from one line to the next. 0 for a file indented with tabs. */
function indentStep(lines: string[]): number {
  const seen = new Map<number, number>();
  let last = 0;
  for (const l of lines) {
    if (!l.trim()) continue;
    const ind = indentOf(l);
    if (ind.includes('\t')) return 0;
    if (ind.length > last) seen.set(ind.length - last, (seen.get(ind.length - last) ?? 0) + 1);
    last = ind.length;
  }
  return [...seen].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0;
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
  const step = indentStep(lines);
  const reindented = trimBlankEnds(newS.split(/\r?\n/)).map((l) => {
    if (!l.trim()) return '';
    const ind = indentOf(l);
    const known = map.get(ind);
    if (known !== undefined) return known + l.trimStart();
    // A level no matched line has: move it as far as the closest matched level moved.
    const k = keys.find((key) => ind.startsWith(key));
    const low = keys[keys.length - 1];
    const lift = map.get(low)!.length - low.length;
    const moved = k !== undefined ? map.get(k)! + ind.slice(k.length) : step ? ' '.repeat(Math.max(0, ind.length + lift)) : map.get(low)!;
    // If that is no level this file uses but the line's own indent is, only the copied lines were off, not this one.
    const offGrid = step > 0 && (moved.length % step !== 0 || (k === undefined && ind.length + lift < 0));
    return (offGrid && !ind.includes('\t') && ind.length % step === 0 ? ind : moved) + l.trimStart();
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

/** The file lines around the line most like the first line of `old`, numbered as `N|text`. Empty if nothing is close. */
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
    .map((l, i) => numbered(from + i + 1, l, width))
    .join('\n');
}
