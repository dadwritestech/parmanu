import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../git/git';
import { listFiles } from '../tools/walk';
import type { AskTrigger, TriggerKind } from './types';

const EXT = 'py|js|mjs|cjs|jsx|ts|tsx|go|rs|java|kt|c|cc|cpp|cxx|h|hpp|rb|php|cs|swift|json|toml|ya?ml|md|txt|sh|sql|html|css';
const FILE_REF = new RegExp(`(?<![\\w/.-])((?:[\\w.-]+/)*[\\w-]+\\.(?:${EXT}))(?![\\w/])`, 'g');
const HAS_EXT = new RegExp(`\\.(?:${EXT})$`);
const SYMBOL = /`([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)(\(\))?`/g;
const CREATE = /\b(create|add|new|write|generate|make|implement|introduce)\b/i;

/** Backticked words count as symbols only if they look like code: snake_case, camelCase, dotted, or followed by (). */
const looksLikeSymbol = (name: string, parens: boolean) => parens || /[_.]|[a-z][A-Z]/.test(name);

/**
 * Files and backticked symbols the task names that cannot be found in the repo.
 * Names the task asks to create are skipped, using the 40 characters before each mention.
 */
export function missingReferents(root: string, task: string): string[] {
  const files = listFiles(root);
  const out = new Set<string>();
  const creating = (at: number) => CREATE.test(task.slice(Math.max(0, at - 40), at));

  for (const m of task.matchAll(FILE_REF)) {
    const ref = m[1];
    if (creating(m.index ?? 0)) continue;
    if (existsSync(join(root, ref)) || files.some((f) => f === ref || f.endsWith(`/${ref}`))) continue;
    out.add(ref);
  }
  for (const m of task.matchAll(SYMBOL)) {
    const sym = m[1];
    if (HAS_EXT.test(sym) || !looksLikeSymbol(sym, Boolean(m[2])) || creating(m.index ?? 0)) continue;
    const name = sym.split('.').at(-1)!;
    if (git(root, ['grep', '-q', '-I', '--untracked', '-F', '--', name]).code !== 0) out.add(sym);
  }
  return [...out];
}

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []);

export function jaccard(a: string, b: string): number {
  const A = words(a);
  const B = words(b);
  if (A.size === 0 && B.size === 0) return 1;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / (A.size + B.size - shared);
}

/** True when any two goal restatements share less than `threshold` of their words. */
export function samplesDisagree(samples: string[], threshold = 0.35): boolean {
  for (let i = 0; i < samples.length; i++) {
    for (let j = i + 1; j < samples.length; j++) if (jaccard(samples[i], samples[j]) < threshold) return true;
  }
  return false;
}

export function scopeCreep(
  changed: string[],
  planned: string[],
  lines: number,
  maxLines: number,
  maxUnplanned = 3,
): { reason: string; unplanned: string[] } | null {
  const plan = new Set(planned);
  const unplanned = changed.filter((f) => !plan.has(f));
  if (unplanned.length >= maxUnplanned) {
    return { reason: `${unplanned.length} files changed that are not in the plan: ${unplanned.join(', ')}`, unplanned };
  }
  if (lines > maxLines) return { reason: `${lines} lines changed, more than the ${maxLines}-line budget`, unplanned };
  return null;
}

export function budgetExceeded(start: number, wallMs: number, now = Date.now(), fraction = 0.8): boolean {
  return now - start >= wallMs * fraction;
}

export function trigger(kind: TriggerKind, summary: string, options: string[], dflt = options[0], tried: string[] = []): AskTrigger {
  return { kind, summary, options, default: dflt, tried };
}
