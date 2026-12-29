import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { changedFiles, fileAtRef, git } from '../git/git';

/**
 * Trial files: the scripts a model writes to reproduce a bug or try an idea, and then leaves in the user's project.
 * On eight real pull requests the 27B left them behind in five, and could not even clean up itself: once it deleted its
 * own check script the check failed, and the last green state, script included, was put back. So the harness does it,
 * after the last check has run. Files are moved into the run's own folder, never deleted.
 */

/** Names nobody gives a file they mean to keep. Not `temp`: temp_converter.py is a real module. */
const STRONG = /^(repro|reproduce|reproduction|scratch|tmp)([_\-.]|$)/i;
const STRONG_DIR = /^(scratch|tmp)\//i;
const SCRIPT = /\.(js|cjs|mjs|ts|cts|mts|py|sh|rb|php|pl|ps1|bat|cmd|lua)$/i;
/** Saved command output: only when a shell command named the file and no file tool wrote it. */
const OUTPUT = /\.(txt|log|out|err|diff|patch|bak|orig)$/i;
const REAL_TEXT = /^(requirements|constraints|cmakelists|robots|llms|humans|readme|license|notice|changelog|authors)/i;
export const TESTS = /(^|\/)(tests?|testing|specs?|__tests__)\/|(^|\/)test_[^/]*$|_tests?\.\w+$|\.(test|spec)\.\w+$/i;
/** The user asked for a script like this, so even an obvious name is asked about first. */
const WANTS_SCRIPT = /\b(write|create|add|make|give)\b[^.\n]{0,40}\b(repro\w*|scratch|script)\b/i;

export interface TrialInput {
  root: string;
  base: string;
  /** Untracked files that were there before the run: the user's. */
  before: string[];
  /** Everything the user asked for. */
  request: string;
  /** File names the model wrote with its file tools, and those in its shell commands. */
  wrote: Iterable<string>;
  ran: Iterable<string>;
}

/** The file names in a shell command, for example `node ./check_task.cjs | head` gives check_task.cjs. */
export const namesIn = (cmd: string): string[] => [...new Set(cmd.match(/[\w.-]*\w\.\w+/g) ?? [])];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function mentions(text: string, file: string): boolean {
  const name = basename(file);
  const stem = name.replace(/\.\w+$/, '');
  return text.includes(name) || new RegExp(`[./]${escape(stem)}['"]|\\b(import|from)\\s+${escape(stem)}\\b`).test(text);
}

/**
 * The run's trial files. `sure` have a name that says so; `ask` are scripts the model wrote and ran, and output it
 * saved, in the project's top folder or in a new one, which could still be part of the work, so the model is asked first.
 */
export function trialFiles(t: TrialInput): { sure: string[]; ask: string[] } {
  const none = { sure: [], ask: [] };
  // A run that changed no existing file is building something new: its scripts may be the whole point.
  if (!git(t.root, ['diff', '--name-only', '--diff-filter=MDT', t.base]).out.trim()) return none;
  const before = new Set(t.before);
  const wrote = new Set(t.wrote);
  const ran = new Set(t.ran);
  const changed = changedFiles(t.root, t.base);
  const isNew = (f: string) => !before.has(f) && existsSync(join(t.root, f)) && fileAtRef(t.root, t.base, f) === null;
  const inNewPlace = (f: string) => !f.includes('/') || !git(t.root, ['ls-tree', t.base, f.split('/')[0]!]).out.trim();
  const kind = (f: string): 'sure' | 'ask' | null => {
    const name = basename(f);
    if ((!wrote.has(name) && !ran.has(name)) || t.request.includes(name) || !isNew(f)) return null;
    if (/(^|\/)(tests?|testing|specs?|__tests__)\//i.test(f)) return null;
    if (STRONG.test(name) || (STRONG_DIR.test(f) && inNewPlace(f))) return WANTS_SCRIPT.test(t.request) ? 'ask' : 'sure';
    if (TESTS.test(f) || !ran.has(name) || !inNewPlace(f)) return null;
    return SCRIPT.test(f) || (OUTPUT.test(f) && !REAL_TEXT.test(name) && !wrote.has(name)) ? 'ask' : null;
  };
  const found = new Map(changed.map((f) => [f, kind(f)] as const).filter(([, k]) => k !== null));
  if (!found.size) return none;
  const rest = changed
    .filter((f) => !found.has(f) && existsSync(join(t.root, f)) && statSync(join(t.root, f)).size < 2_000_000)
    .map((f) => readFileSync(join(t.root, f), 'utf8'));
  const free = [...found].filter(([f]) => !rest.some((text) => mentions(text, f)));
  return { sure: free.filter(([, k]) => k === 'sure').map(([f]) => f), ask: free.filter(([, k]) => k === 'ask').map(([f]) => f) };
}

/**
 * Whether the run has begun on the project itself: an existing file changed, or a new one that is not a trial script.
 * A new script in the top folder that the model also ran counts as a trial.
 */
export function projectTouched(t: Pick<TrialInput, 'root' | 'base' | 'before' | 'ran'>): boolean {
  const before = new Set(t.before);
  const ran = new Set(t.ran);
  return changedFiles(t.root, t.base).some((f) => {
    if (fileAtRef(t.root, t.base, f) !== null) return true;
    if (before.has(f)) return false;
    const name = basename(f);
    return !STRONG.test(name) && !STRONG_DIR.test(f) && !(!f.includes('/') && ran.has(name) && (SCRIPT.test(f) || OUTPUT.test(f)));
  });
}

export const askTrial = (files: string[]) =>
  `Before finishing: ${files.join(', ')} ${files.length === 1 ? 'looks like a trial file' : 'look like trial files'} you made while working, not part of the change. ${files.length === 1 ? 'It' : 'They'} will be moved out of the project when the run ends; do not delete ${files.length === 1 ? 'it' : 'them'} yourself. If the task needs ${files.length === 1 ? 'it' : 'one of them'} in the project, call finish with a summary that starts with "KEEP: " and the path. Otherwise call finish again.`;

/**
 * The files a finish summary asks to keep. Part of the summary rather than an argument of its own, because the tool
 * list is the same for every run (tests/golden) and changing it mid-run would throw away the server's prompt cache.
 */
export const keepIn = (summary: string): string[] =>
  [...summary.matchAll(/\bKEEP:([^\n]*)/g)].flatMap((m) =>
    m[1]!.split(/[\s,]+/).map((w) => w.replaceAll('\\', '/').replace(/^[`'"]*(\.\/)?|[`'".;:)]*$/g, '')).filter(Boolean),
  );

/** Moves files out of the project into `to`, keeping their paths. Returns those that moved. */
export function moveOut(root: string, to: string, files: string[]): string[] {
  const moved: string[] = [];
  for (const f of files) {
    try {
      const dest = join(to, f);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(join(root, f), dest);
      rmSync(join(root, f));
      moved.push(f);
    } catch {
      continue; // open in another program: it stays where it is
    }
    // Only if the model staged it; otherwise the index would list a file that is gone.
    git(root, ['rm', '-q', '--cached', '--ignore-unmatch', '--', f]);
    for (let d = dirname(f); d !== '.'; d = dirname(d)) {
      if (readdirSync(join(root, d)).length) break;
      rmdirSync(join(root, d));
    }
  }
  return moved;
}

/** On unless ANU_TIDY=0. */
export const tidyFromEnv = (env: Record<string, string | undefined>): boolean => env.ANU_TIDY !== '0';
