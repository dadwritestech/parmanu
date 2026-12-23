import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileAtRef, git } from '../git/git';
import type { Env } from '../runtime/deps';
import type { Checkpoint } from './checkpoint';

/**
 * Does the page this run built still open? One load in a real browser, about a second, after each edit. A model's own
 * check can be a text search that passes on a page whose script does not even parse: the 9B's broken pages were saved
 * as good versions that way (repair test, 27 broken apps, none fixed). Returns the uncaught errors, [] for a page that
 * loads, or null when it cannot be tried (no browser).
 */
export type PageLoad = (file: string) => Promise<string[] | null>;

/** Finish calls refused while the page is broken, before the run may end anyway (as failed). */
export const MAX_LOAD_REFUSALS = 3;
/** A version that loaded is not put back when it holds less than this share of the broken page's text: that is a skeleton. */
export const SKELETON = 0.5;

/** On unless ANU_PAGELOAD=0. */
export function pageLoadFromEnv(env: Env): PageLoad | undefined {
  if (env.ANU_PAGELOAD === '0') return undefined;
  return async (file) => {
    const { findBrowser } = await import('../browser/launch');
    const bin = findBrowser(env);
    if (!bin) return null;
    const { loadErrors } = await import('../browser/look');
    return loadErrors(bin, pathToFileURL(file).href);
  };
}

/** The error without its file and line, which move when the page is edited. */
const text = (e: string) => e.replace(/ \([^()]*, line \d+\)$/, '');

/** The errors that were not there before the run. */
export const newErrors = (now: string[], before: string[]) => {
  const old = new Set(before.map(text));
  return now.filter((e) => !old.has(text(e)));
};

/** Errors the page had before the run started: its folder as it was at base, opened from a temporary copy. */
export async function errorsAtStart(root: string, base: string, page: string, load: PageLoad): Promise<string[]> {
  if (fileAtRef(root, base, page) === null) return [];
  const dir = posix.dirname(page);
  const files = git(root, ['ls-tree', '-r', '--name-only', base, '--', dir === '.' ? '.' : `${dir}/`]).out.split('\n');
  const tmp = mkdtempSync(join(tmpdir(), 'parmanu-page-'));
  try {
    for (const f of files.filter((x) => /\.(html?|m?js|css|json|svg)$/i.test(x)).slice(0, 400)) {
      const at = join(tmp, f);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, fileAtRef(root, base, f) ?? '');
    }
    return (await load(join(tmp, page))) ?? [];
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The page's failure as check output: what broke, where, and what to do about it. */
export const loadMessage = (page: string, errors: string[]) =>
  `PAGE BROKEN: parmanu opened ${page} in a real browser and its script stopped with an error while loading, so the page does not work:
${errors.slice(0, 5).map((e) => `- ${e}`).join('\n')}
Read ${page} around the line named above and fix that first. The work cannot pass until the page loads without errors.`;

export const refusedMessage = (page: string, errors: string[]) => `Not finished. ${loadMessage(page, errors)}`;

const size = (cp: Checkpoint) => Object.entries(cp.files).reduce((n, [f, t]) => n + (/\.(html?|m?js|css)$/i.test(f) ? (t?.length ?? 0) : 0), 0);

/** Whether the last version that loaded is worth more than the broken one: it is, unless it was only the start of a page. */
export const worthRestoring = (loaded: Checkpoint, now: Checkpoint) => size(loaded) >= size(now) * SKELETON;
