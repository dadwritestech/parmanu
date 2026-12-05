import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileAtRef } from '../git/git';
import { runShell, type ShellResult } from '../tools/shell';
import type { Checkpoint } from './checkpoint';

/**
 * A check version that once passed: its command plus the content of its test files at that moment. 13794 (gn3) went
 * green at turn 26 with a correct fix, then weakened its repro at turn 58 and finished on a wrong fix; the final code
 * has to pass every check that once passed, unless the model says that check was wrong.
 */
export interface RatchetEntry {
  cmd: string;
  files: Record<string, string>;
  turn: number;
}

const TEST_PATH = /(^|\/)(tests?|testing)\/|(^|\/)test_[^/]*$|_tests?\.py$/;

/** New files and test files at a green checkpoint: what a check is made of, as opposed to the fix. */
export function checkFiles(root: string, base: string, cp: Checkpoint): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [f, content] of Object.entries(cp.files)) {
    if (content === null) continue;
    if (TEST_PATH.test(f) || fileAtRef(root, base, f) === null) out[f] = content;
  }
  return out;
}

const key = (e: { cmd: string; files: Record<string, string> }) => JSON.stringify([e.cmd, Object.entries(e.files).sort()]);

/** Adds an entry, dropping an identical earlier one; keeps the 4 most recent distinct versions. */
export function addEntry(list: RatchetEntry[], e: RatchetEntry): RatchetEntry[] {
  return [...list.filter((x) => key(x) !== key(e)), e].slice(-4);
}

/** Runs an earlier check version against the current code: its test files are put in place for the run only. */
export async function runEntry(root: string, e: RatchetEntry, timeoutMs: number): Promise<ShellResult> {
  const saved = new Map<string, Buffer | null>();
  for (const [f, content] of Object.entries(e.files)) {
    const abs = join(root, f);
    saved.set(f, existsSync(abs) ? readFileSync(abs) : null);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  try {
    return await runShell(e.cmd, root, timeoutMs);
  } finally {
    for (const [f, content] of saved) {
      if (content === null) rmSync(join(root, f), { force: true });
      else writeFileSync(join(root, f), content);
    }
  }
}

/** The earlier versions, other than the current one, that fail on the current code. */
export async function failingEntries(
  root: string,
  list: RatchetEntry[],
  current: { cmd: string; files: Record<string, string> } | null,
  timeoutMs: number,
): Promise<Array<{ e: RatchetEntry; run: ShellResult }>> {
  const out: Array<{ e: RatchetEntry; run: ShellResult }> = [];
  for (const e of list) {
    if (current && key(e) === key(current)) continue;
    const run = await runEntry(root, e, timeoutMs);
    if (run.code !== 0) out.push({ e, run });
  }
  return out;
}
