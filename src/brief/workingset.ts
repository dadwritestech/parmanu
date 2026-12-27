import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { estTokens } from '../capsule/trim';
import { listFiles } from '../tools/walk';
import { clipTokens } from './brief';
import { numbered } from '../tools/numbered';

const view = (lines: string[], from: number) => lines.map((l, i) => numbered(from + i, l)).join('\n');

/** Whole file up to `maxLines`; otherwise ±40 lines around lines that mention a hint (or the first 80 lines). */
export function fileView(root: string, path: string, hints: string[], maxLines = 300): string {
  const abs = join(root, path);
  if (!existsSync(abs)) return '(new file; it does not exist yet)';
  const lines = readFileSync(abs, 'utf8').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length <= maxLines) return view(lines, 1);

  const lowHints = hints.map((h) => h.toLowerCase()).filter(Boolean);
  const hits = lines.flatMap((l, i) => (lowHints.some((h) => l.toLowerCase().includes(h)) ? [i] : []));
  if (hits.length === 0) return `${view(lines.slice(0, 80), 1)}\n... (${lines.length} lines total)`;

  const spans: Array<[number, number]> = [];
  for (const h of hits) {
    const s = Math.max(0, h - 40);
    const e = Math.min(lines.length, h + 41);
    const last = spans.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else spans.push([s, e]);
  }
  return spans.map(([s, e]) => view(lines.slice(s, e), s + 1)).join('\n...\n') + `\n... (${lines.length} lines total)`;
}

export function buildWorkingSet(root: string, files: string[], hints: string[], maxTokens: number): string {
  const parts: string[] = [];
  let used = 0;
  for (const f of [...new Set(files)]) {
    const view = `## ${f}\n${fileView(root, f, hints)}`;
    const t = estTokens(view);
    if (used + t <= maxTokens) {
      parts.push(view);
      used += t;
    } else if (maxTokens - used > 200) {
      parts.push(clipTokens(view, maxTokens - used));
      used = maxTokens;
    } else {
      parts.push(`## ${f}\n(omitted to save space; use the read tool)`);
    }
  }
  return parts.join('\n\n');
}

export function repoOverview(root: string, maxTokens = 400): string {
  return clipTokens(`Repository files:\n${listFiles(root, 400).join('\n')}`, maxTokens);
}
