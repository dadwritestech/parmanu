import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { changedFiles, git } from '../git/git';
import type { ShellResult } from '../tools/shell';
import { bytesAt, failures, list, plain, PROSE, shown, type Step, swapped, tail, testSteps } from './checks';

/**
 * The finish rule: a change is done when nothing that worked is broken and a test shows what it fixed. The models run
 * the test files they think of; on real pull requests the points went to what they did not run: another test file, the
 * type check, the linter. Four of eight projects fail their own test command before any change, so an exit code alone
 * says nothing, and every failure is compared with the original code.
 */
export interface ProveInput {
  root: string;
  base: string;
  /** Trial files, which leave the project when the run ends: out of the way while the tests run. */
  aside: string[];
  /** Untracked files from before the run: the user's, never touched. */
  before: string[];
  /** Where a copy of every swapped file is kept while the original code is in place. */
  backup: string;
  budgetMs: number;
  /** Results on the original code, by step; they hold for the whole run. */
  original: Map<string, ShellResult>;
  run: (cmd: string, timeoutMs: number) => Promise<ShellResult>;
}

export interface ProveResult {
  verdict: 'broken' | 'no_tests' | 'unproven' | 'ok' | 'unknown' | 'skipped';
  message: string | null;
  why?: string;
  steps: { cmd: string; code: number }[];
}

export const proveFromEnv = (env: Record<string, string | undefined>): boolean => env.ANU_PROVE === '1';

const TEST_PATH = /(^|\/)(tests?|testing|specs?|__tests__)\/|(^|\/)test_[^/]*$|_tests?\.\w+$|\.(test|spec|tst)\.\w+$/i;

const NO_TEST = `Not finished: this project has tests, and your change adds none.
Add a test to the project's existing test files, in their style, that fails on the original code and passes now. Cover the cases the task names, not only the first one. Then run it and call finish again.
If the change cannot alter what the code does (a comment, a rename, documentation), say so in the summary and call finish again.`;

export async function prove(p: ProveInput): Promise<ProveResult> {
  const { root, base } = p;
  const end = Date.now() + p.budgetMs;
  const ran: ProveResult['steps'] = [];
  const done = (verdict: ProveResult['verdict'], message: string | null = null, why?: string): ProveResult => ({ verdict, message, why, steps: ran });

  const mine = changedFiles(root, base).filter((f) => !p.before.includes(f) && !p.aside.includes(f));
  const was = new Map(mine.map((f) => [f, bytesAt(root, base, f)]));
  const tracked = mine.filter((f) => was.get(f) !== null);
  if (!tracked.some((f) => !PROSE.test(f) || TEST_PATH.test(f))) return done('skipped', null, 'no code of the project changed');

  const inBase = git(root, ['ls-tree', '-r', '--name-only', base]).out.split('\n').filter((f) => TEST_PATH.test(f));
  const testPlaces = new Set(inBase.map((f) => (f.includes('/') ? f.split('/')[0] : '')));
  // A new test_x.py in the top folder of a project whose tests live in tests/ is a trial script, not a test.
  const isTest = (f: string) => TEST_PATH.test(f) && (was.get(f) !== null || testPlaces.has(f.includes('/') ? f.split('/')[0]! : ''));
  const inline = () => /^\+\s*#\[(tokio::)?test\b/m.test(git(root, ['diff', base, '--', '*.rs']).out);
  const tests = mine.filter((f) => isTest(f) && existsSync(join(root, f)));
  const steps = testSteps(root);

  class Late extends Error {}
  const go = async (s: Step): Promise<ShellResult> => {
    const left = end - Date.now();
    if (left < 5_000) throw new Late();
    const r = await p.run(s.cmd, left);
    ran.push({ cmd: s.cmd, code: r.code });
    if (r.timedOut) throw new Late();
    return r;
  };
  const builds = steps.filter((s) => s.kind === 'build');
  /** Runs steps on other code, building it first; the build of the current code is put back after. */
  const on = async (to: Map<string, Uint8Array | null>, which: Step[]): Promise<Map<string, ShellResult>> => {
    const out = new Map<string, ShellResult>();
    try {
      await swapped(root, p.backup, to, async () => {
        for (const s of steps) if (s.kind === 'build' || which.includes(s)) out.set(s.cmd, await go(s));
      });
    } finally {
      for (const s of builds) await p.run(s.cmd, 60_000);
    }
    return out;
  };

  const work = async (): Promise<ProveResult> => {
    const now = new Map<string, ShellResult>();
    for (const s of steps) now.set(s.cmd, await go(s));

    const failed = steps.filter((s) => now.get(s.cmd)!.code !== 0);
    const unknown = failed.filter((s) => !p.original.has(s.cmd));
    if (unknown.length) for (const [cmd, r] of await on(was, unknown)) p.original.set(cmd, r);
    const broken: string[] = [];
    for (const s of failed) {
      const old = p.original.get(s.cmd)!;
      const before = failures(old.output, root);
      let names = [...failures(now.get(s.cmd)!.output, root)].filter((n) => !before.has(n));
      if (!names.length && old.code !== 0) continue;
      // Once more, so that a test that fails now and then is not blamed on the change.
      const again = await go(s);
      if (again.code === 0) {
        now.set(s.cmd, again);
        continue;
      }
      const still = failures(again.output, root);
      names = names.filter((n) => still.has(n)).sort();
      if (!names.length && old.code !== 0) continue;
      broken.push(`\`${shown(s.cmd)}\` (exit ${again.code} with your change, ${old.code} on the original code)${names.length ? `:\n${list(names)}` : ''}\nIts output ends:\n${tail(plain(again.output), 1800)}`);
    }
    if (broken.length) {
      return done('broken', `Not finished: the project's own checks were run on the original code and with your change, and your change breaks these:\n\n${broken.join('\n\n')}\n\nFix the code. Change an existing test only if the task asks for the behaviour it forbids. Then call finish again.`);
    }

    if (!tests.length && !inline()) return inBase.length ? done('no_tests', NO_TEST) : done('ok', null, 'the project has no tests');
    if (!tests.length) return done('ok', null, 'tests inside the source file');
    const source = new Map([...was].filter(([f, bytes]) => !isTest(f) && bytes !== null));
    if (!source.size) return done('ok', null, 'only tests changed');
    // A fix to types alone may be shown by the type check only.
    const suites = steps.filter((s) => s.kind === 'test' || s.kind === 'types');
    if (!suites.length) return done('unknown', null, 'no test command found');
    const old = await on(source, suites);
    let readable = true;
    for (const s of suites) {
      const o = old.get(s.cmd)!;
      const n = now.get(s.cmd)!;
      if (o.code !== 0 && n.code === 0) return done('ok');
      const still = failures(n.output, root);
      const names = failures(o.output, root);
      if ([...names].some((x) => !still.has(x))) return done('ok');
      if (o.code !== 0 && !names.size) readable = false;
    }
    if (!readable) return done('unknown', null, 'no failing tests could be read from the output');
    return done(
      'unproven',
      `Not finished: your tests (${tests.slice(0, 5).join(', ')}) also pass on the original code, so they do not show that anything was fixed.\nThe source files were put back to the original, the project's tests were run with your new tests in place, and nothing failed that passes now. Write a test for exactly what the task says is wrong, run it with the baseline tool to see it fail there, then call finish again.\nIf the change is not meant to alter what the code does, say so in the summary and call finish again.`,
    );
  };

  try {
    return await swapped(root, `${p.backup}-aside`, new Map(p.aside.map((f) => [f, null])), work);
  } catch (e) {
    if (e instanceof Late) return done('skipped', null, 'out of time');
    throw e;
  }
}
