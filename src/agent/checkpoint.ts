import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { changedFiles, git, revertFiles } from '../git/git';

/**
 * A green checkpoint: the content of every changed file at the moment the check passed. M0 showed the 27B often
 * has a correct fix at step ~47 and then keeps changing things until the step limit; restoring the last green
 * state means wandering after the fix can no longer cost the fix.
 */
export interface Checkpoint {
  files: Record<string, string | null>;
  diff: string;
}

export function takeCheckpoint(root: string, base: string): Checkpoint {
  const files: Record<string, string | null> = {};
  for (const f of changedFiles(root, base)) {
    const abs = join(root, f);
    files[f] = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
  }
  return { files, diff: git(root, ['diff', base]).out };
}

/** True when the working tree is exactly the checkpoint. */
export function atCheckpoint(root: string, base: string, cp: Checkpoint): boolean {
  const now = takeCheckpoint(root, base);
  const a = Object.keys(now.files).sort();
  const b = Object.keys(cp.files).sort();
  return a.length === b.length && a.every((f, i) => f === b[i] && now.files[f] === cp.files[f]);
}

export function restoreCheckpoint(root: string, base: string, cp: Checkpoint): void {
  const extra = changedFiles(root, base).filter((f) => !(f in cp.files));
  revertFiles(root, base, extra);
  for (const [f, content] of Object.entries(cp.files)) {
    const abs = join(root, f);
    if (content === null) revertFiles(root, base, [f]);
    else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
  }
}
