import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileAtRef, git } from '../git/git';
import type { GateResult } from './gates';

/**
 * whitespace_intact: fails when a line's only change is its indentation and no new (or removed) block
 * explains it. Small models often re-indent lines they did not mean to touch (e.g. a closing brace),
 * which tests rarely notice.
 */

const TASK_ALLOWS_REFORMAT = /\b(re-?indent\w*|indentation|reformat\w*|whitespace|prettier|code style)\b|\bformat(ting)?\s+(the\s+)?(code|files?)\b/i;

const indentWidth = (l: string) => {
  let w = 0;
  for (const c of l) {
    if (c === ' ') w += 1;
    else if (c === '\t') w += 4;
    else break;
  }
  return w;
};
const lead = (l: string) => /^[ \t]*/.exec(l)![0];

interface Hunk {
  removed: Array<{ line: number; text: string }>;
  added: Array<{ line: number; text: string }>;
}

function parseHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  let h: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of diff.split('\n')) {
    const l = raw.replace(/\r$/, '');
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (m) {
      h = { removed: [], added: [] };
      hunks.push(h);
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      continue;
    }
    if (!h) continue;
    if (l.startsWith('-')) h.removed.push({ line: oldNo++, text: l.slice(1) });
    else if (l.startsWith('+')) h.added.push({ line: newNo++, text: l.slice(1) });
  }
  return hunks;
}

/**
 * Walks up from `line` through changed lines. The shift is explained if a changed line that is not
 * itself a shifted twin opens a block, i.e. has less indentation than `width`.
 */
function explainedByBlock(lines: string[], changed: Map<number, string>, twins: Set<number>, line: number, width: number): boolean {
  for (let k = line - 1; k >= 1; k--) {
    const text = lines[k - 1] ?? '';
    if (!text.trim()) continue;
    if (!changed.has(k)) return false;
    if (!twins.has(k) && indentWidth(text) < width) return true;
  }
  return false;
}

function shiftsIn(root: string, base: string, file: string): string[] {
  const before = fileAtRef(root, base, file);
  const abs = join(root, file);
  if (before === null || !existsSync(abs)) return [];
  const oldLines = before.split(/\r?\n/);
  const newLines = readFileSync(abs, 'utf8').split(/\r?\n/);
  const hunks = parseHunks(git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', base, '--', file]).out);

  const added = new Map<number, string>();
  const removed = new Map<number, string>();
  const pairs: Array<{ old: { line: number; text: string }; now: { line: number; text: string } }> = [];
  for (const h of hunks) {
    for (const a of h.added) added.set(a.line, a.text);
    for (const r of h.removed) removed.set(r.line, r.text);
    const used = new Set<number>();
    for (const r of h.removed) {
      const key = r.text.trim();
      if (!key) continue;
      const a = h.added.find((x) => !used.has(x.line) && x.text.trim() === key && lead(x.text) !== lead(r.text));
      if (!a) continue;
      used.add(a.line);
      pairs.push({ old: r, now: a });
    }
  }
  const newTwins = new Set(pairs.map((p) => p.now.line));
  const oldTwins = new Set(pairs.map((p) => p.old.line));

  const out: string[] = [];
  for (const p of pairs) {
    const wOld = indentWidth(p.old.text);
    const wNew = indentWidth(p.now.text);
    if (wOld === wNew) continue; // tabs vs spaces of the same width
    const ok =
      wNew > wOld
        ? explainedByBlock(newLines, added, newTwins, p.now.line, wNew) // wrapped in a new block
        : explainedByBlock(oldLines, removed, oldTwins, p.old.line, wOld); // its block was removed
    if (!ok) out.push(`${file} line ${p.now.line}: only the indentation changed (${JSON.stringify(p.old.text)} -> ${JSON.stringify(p.now.text)})`);
  }
  return out;
}

export function whitespaceIntact(root: string, base: string, files: string[], task: string): GateResult {
  if (TASK_ALLOWS_REFORMAT.test(task)) return { gate: 'whitespace_intact', pass: true, reason: 'task asks for formatting', skipped: true };
  const problems = files.flatMap((f) => shiftsIn(root, base, f));
  if (!problems.length) return { gate: 'whitespace_intact', pass: true, reason: 'ok' };
  const shown = problems.slice(0, 5);
  const more = problems.length > shown.length ? `\n(and ${problems.length - shown.length} more)` : '';
  return {
    gate: 'whitespace_intact',
    pass: false,
    reason: `${shown.join('\n')}${more}\nPut the original indentation back on these lines; the task does not need it changed.`,
    evidence: { lines: problems },
  };
}
