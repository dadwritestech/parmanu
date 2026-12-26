import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { changedFiles } from '../git/git';
import type { ShellResult } from '../tools/shell';
import { resolveVerifyCmd } from '../verify/verify';
import { failingTests } from './baseline';
import { TESTS } from './trial';

/**
 * The project's own checks: before a run may end, parmanu itself runs the project's type check and its whole test
 * command. The models run the test files they think of; on real pull requests they handed in work with ten new type
 * errors and with four of their own tests failing. Many projects fail their own checks before any change, so an exit
 * code says nothing by itself: failures are compared with the original code and only new ones count.
 */
export const CHECKS = {
  /** Times one run may be sent back. */
  backs: 3,
  /** All checks at one finish: at most this, and at most a third of the time left. */
  capMs: 300_000,
  /** The type check alone, when the clock starts a review of unfinished work. */
  midMs: 90_000,
  /**
   * A run still going at this share of its time is told to finish, with a full round of checks. One 27B run used its
   * whole hour, so nothing ever looked at the failing test it handed in.
   */
  wrapUp: 0.8,
  /** Failing test files rerun on their own for the comparison. */
  files: 20,
};

export const checksFromEnv = (env: Record<string, string | undefined>): boolean => env.ANU_CHECKS === '1';

export interface Step {
  cmd: string;
  kind: 'types' | 'build' | 'lint' | 'test';
}

export interface ChecksInput {
  root: string;
  base: string;
  /** Trial files, which leave the project when the run ends: out of the way meanwhile. */
  aside: string[];
  /** Where a copy of every swapped file is kept while the original code is in place. */
  backup: string;
  budgetMs: number;
  /** Results on the original code, by command; they hold for the whole run. */
  original: Map<string, ShellResult>;
  /** Commands that ran out of time once; not tried again in this run. */
  slow: Set<string>;
  /** Existing tests the model was already asked about because it edited them; not sent again. */
  asked: Set<string>;
  typesOnly?: boolean;
  run: (cmd: string, timeoutMs: number) => Promise<ShellResult>;
}

export interface ChecksResult {
  /** What the model must repair, or null. */
  broken: string | null;
  /** One line per check, for the reviewer. */
  notes: string[];
  steps: { cmd: string; code: number; ms: number }[];
}

export const PROSE = /\.(md|mdx|txt|rst|adoc)$/i;
const LINT = /lint|format|fmt|prettier|biome/i;
const BUILD = /build|compile/i;
const TYPES = /\b(tsc|tsgo|vue-tsc|svelte-check)\b/;
const TYPE_SCRIPTS = ['typecheck', 'type-check', 'check-types', 'check:types', 'tsc', 'check'];
// Fresh each time: with its cache, mypy leaves out old errors after files are swapped, and they then look new.
const MYPY = 'python -m mypy --no-incremental';
const PYTEST = 'python -m pytest -q -rfE --continue-on-collection-errors';
const BIN = 'PATH="$PWD/node_modules/.bin:$PATH" ';

const kindOf = (label: string): Step['kind'] =>
  TYPES.test(label) || /type-?check/i.test(label) ? 'types' : LINT.test(label) ? 'lint' : BUILD.test(label) ? 'build' : 'test';

/** `a && b` as its parts, or null when the line does anything else that a split would change. */
function chain(line: string): string[] | null {
  const bare = line.replace(/"[^"]*"|'[^']*'/g, (q) => 'q'.repeat(q.length));
  if (/[;|\n()]|(^|[^&])&([^&]|$)/.test(bare)) return null;
  const parts: string[] = [];
  let from = 0;
  for (const m of bare.matchAll(/&&/g)) {
    parts.push(line.slice(from, m.index).trim());
    from = m.index + 2;
  }
  parts.push(line.slice(from).trim());
  // `cd x` and `export A=1` change the shell for what follows.
  return parts.some((p) => !p || /^(cd|export|set|source|\.)\s/.test(p)) ? null : parts;
}

function scriptsOf(dir: string): Record<string, string> {
  try {
    const s = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts;
    return s && typeof s === 'object' ? s : {};
  } catch {
    return {};
  }
}

/** npm test as separate steps: in one chain the first failure hides the rest (cheerio's linter crashes before its types). */
export function testSteps(root: string): Step[] {
  const found = resolveVerifyCmd(root, {});
  if (!found) return [];
  if (found.source !== 'detected') return [{ cmd: found.cmd, kind: 'test' }];
  if (found.cmd === 'python -m pytest -rA') return [{ cmd: PYTEST, kind: 'test' }];
  if (found.cmd !== 'npm test') return [{ cmd: found.cmd, kind: 'test' }];
  const scripts = scriptsOf(root);
  const expand = (name: string, seen: string[]): Step[] => {
    const whole: Step[] = [{ cmd: name === 'test' ? 'npm test' : `npm run ${name}`, kind: kindOf(name) }];
    const parts = typeof scripts[name] === 'string' && !scripts[`pre${name}`] && !scripts[`post${name}`] && !seen.includes(name) ? chain(scripts[name]) : null;
    // One build is one step: its parts are of no use apart.
    if (!parts || parts.length < 2 || kindOf(name) === 'build') return whole;
    return parts.flatMap((p) => {
      const sub = p.match(/^(?:npm|pnpm|yarn|bun) run ([\w:.-]+)$/);
      return sub ? expand(sub[1]!, [...seen, name]) : [{ cmd: BIN + p, kind: kindOf(p) }];
    });
  };
  return expand('test', []);
}

const text = (root: string, f: string) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8').replace(/\r/g, '') : '');

/** How the project itself runs mypy: its pre-commit hook, its tox file, or its settings. */
function mypyCmds(root: string): string[] {
  const hook = text(root, '.pre-commit-config.yaml').match(/^\s*entry:\s*['"]?(?:python -m )?mypy( [^'"\n]*)?['"]?\s*$/m);
  if (hook) return [`${MYPY}${(hook[1] ?? '').trimEnd()}`];
  const tox = [...text(root, 'tox.ini').matchAll(/^\s*(?:[\w,{}!.-]+:\s+)?(?:python -m )?mypy[ \t]+([^\s=<>~!;].*)$/gm)]
    .map((m) => m[1]!.replace(/\{posargs(?::([^}]*))?\}/g, '$1').trim())
    .filter((args) => args && !/[{};&|]/.test(args));
  if (tox.length) return [...new Set(tox)].map((args) => `${MYPY} ${args}`);
  const toml = text(root, 'pyproject.toml').match(/^\[tool\.mypy\]\n([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1];
  const ini = ['mypy.ini', '.mypy.ini', 'setup.cfg'].map((f) => text(root, f).match(/^\[mypy\]\n([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1]).find((s) => s !== undefined);
  // Settings without files name no target; guessing one checks code the project does not.
  return [toml, ini].some((s) => s && /^(files|packages|modules)\s*=/m.test(s)) ? [MYPY] : [];
}

/** The project's type check, for the parts of it that changed. */
export function typeSteps(root: string, changed: string[]): Step[] {
  const out: string[] = [];
  if (changed.some((f) => /\.pyi?$/.test(f))) out.push(...mypyCmds(root));
  if (changed.some((f) => /\.([cm]?[jt]sx?|svelte|vue)$/.test(f))) {
    const dirs = new Set<string>();
    for (const f of changed) {
      let d = dirname(f).replaceAll('\\', '/');
      while (d !== '.' && !existsSync(join(root, d, 'package.json'))) d = dirname(d);
      dirs.add(d);
    }
    for (const d of dirs) {
      const at = join(root, d);
      const scripts = scriptsOf(at);
      const name = TYPE_SCRIPTS.find((n) => typeof scripts[n] === 'string' && (n !== 'check' || TYPES.test(scripts[n]!)));
      const go = d === '.' ? '' : `cd '${d}' && `;
      if (name) out.push(`${go}npm run ${name}`);
      else if (existsSync(join(at, 'tsconfig.json')) && existsSync(join(at, 'node_modules', '.bin', 'tsc'))) out.push(`${go}node_modules/.bin/tsc --noEmit`);
    }
  }
  return out.map((cmd) => ({ cmd, kind: 'types' }));
}

export const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');

/** Everything a runner, type checker or linter names as failing, without line numbers, which any edit moves. */
export function failures(out: string, root = ''): Set<string> {
  const t = plain(out);
  const s = failingTests(t);
  const at = root.replaceAll('\\', '/').toLowerCase();
  const rel = (f: string) => {
    const p = f.replaceAll('\\', '/');
    return at && p.toLowerCase().startsWith(`${at}/`) ? p.slice(at.length + 1) : p;
  };
  // The same message twice in a file is two errors: a second one may be new.
  const add = (name: string) => {
    let n = 1;
    while (s.has(n > 1 ? `${name} (${n})` : name)) n++;
    s.add(n > 1 ? `${name} (${n})` : name);
  };
  // A test that hangs or crashes Python ends the run before any summary; only the stack names it.
  if (/^\++ Timeout \++$|^Fatal Python error/m.test(t)) {
    const last = [...t.matchAll(/^\s*File "(.+?\.py)", line \d+,? in (test\w*)\s*$/gm)].at(-1);
    if (last) s.add(`${rel(last[1]!)}::${last[2]}`);
  }
  for (const m of t.matchAll(/^(\S+\.[cm]?[jt]sx?)(?:\(\d+,\d+\)|:\d+:\d+)(?::| -) error (TS\d+: .+)$/gm)) add(`${rel(m[1]!)}: ${m[2]}`);
  for (const m of t.matchAll(/^(\S.*?\.pyi?):\d+(?::\d+)?: error: (.+)$/gm)) {
    // A package this machine lacks is no fault of the change.
    if (!/\[import(-\w+)*\]$/.test(m[2]!)) add(`${rel(m[1]!)}: ${m[2]!.replace(/\bline \d+/g, 'line N').replace(/\s{2,}/g, ' ')}`);
  }
  // eslint: the file on its own line, then "  12:3  error  message  rule".
  let file = '';
  for (const l of t.split('\n')) {
    if (/^(\/|[A-Za-z]:\\)\S.*\.\w+$/.test(l)) file = rel(l);
    else if (!l.trim()) file = '';
    const m = file && l.match(/^\s+\d+:\d+\s+error\s+(.+?)\s*$/);
    if (m) add(`${file}: ${m[1]!.replace(/\s{2,}/g, '  ')}`);
  }
  return s;
}

/** Puts files into another state (null: absent) while `during` runs, then writes back exactly what was there. */
export async function swapped<T>(root: string, backup: string, to: Map<string, Uint8Array | null>, during: () => Promise<T>): Promise<T> {
  const put = (at: string, f: string, bytes: Uint8Array | null) => {
    const p = join(at, f);
    if (bytes === null) rmSync(p, { force: true });
    else {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, bytes);
    }
  };
  const now = new Map([...to.keys()].map((f) => [f, statSync(join(root, f), { throwIfNoEntry: false })?.isFile() ? readFileSync(join(root, f)) : null]));
  if (!now.size) return during();
  for (const [f, bytes] of now) if (bytes) put(backup, f, bytes);
  try {
    for (const [f, bytes] of to) put(root, f, bytes);
    return await during();
  } finally {
    for (const [f, bytes] of now) put(root, f, bytes);
    rmSync(backup, { recursive: true, force: true });
  }
}

/** A file's bytes at a commit: `git show` read as text would change a file that is not UTF-8. */
export function bytesAt(root: string, base: string, f: string): Uint8Array | null {
  const p = Bun.spawnSync(['git', '-c', 'core.autocrlf=false', 'show', `${base}:${f}`], { cwd: root, stdout: 'pipe', stderr: 'ignore' });
  return p.exitCode === 0 ? new Uint8Array(p.stdout) : null;
}

export const list = (xs: string[], n = 15) => xs.slice(0, n).map((x) => `  ${x.length > 300 ? `${x.slice(0, 300)}[...]` : x}`).join('\n') + (xs.length > n ? `\n  [${xs.length - n} more]` : '');
export const tail = (s: string, n: number) => (s.length > n ? `[...]\n${s.slice(-n)}` : s).trim();
export const shown = (c: string) => c.replace(BIN, 'npx ').replace(MYPY, 'python -m mypy').replace(PYTEST, 'python -m pytest');

/** Runs the checks on the project as it is, and what failed again on the original code. */
export async function projectChecks(p: ChecksInput): Promise<ChecksResult> {
  const { root, base } = p;
  const end = Date.now() + p.budgetMs;
  const res: ChecksResult = { broken: null, notes: [], steps: [] };
  const all = changedFiles(root, base).filter((f) => !p.aside.includes(f));
  if (!all.some((f) => !PROSE.test(f))) return res;
  const was = new Map(all.map((f) => [f, bytesAt(root, base, f)]));

  /** Null: out of time. */
  const go = async (cmd: string): Promise<ShellResult | null> => {
    const left = end - Date.now();
    if (left < 5_000) return null;
    const t0 = Date.now();
    const r = await p.run(cmd, left);
    res.steps.push({ cmd, code: r.code, ms: Date.now() - t0 });
    return r.timedOut ? null : r;
  };

  const work = async () => {
    const suite = testSteps(root);
    const inSuite = suite.some((s) => s.kind === 'types');
    let types = [...suite.filter((s) => s.kind === 'types'), ...(inSuite ? [] : typeSteps(root, all))];
    if (types.some((s) => s.cmd.startsWith(MYPY)) && (await go('python -m mypy --version'))?.code !== 0) {
      types = types.filter((s) => !s.cmd.startsWith(MYPY));
      res.notes.push('the type check could not run: mypy is not installed here');
    }
    const builds = suite.filter((s) => s.kind === 'build');
    // Types first: they are quick, and a slow test suite must not hide them.
    const steps = [...types, ...(p.typesOnly ? [] : suite.filter((s) => s.kind !== 'types'))];

    /** Runs one command on the original code; a build of the current code is put back after. */
    const onOriginal = async (s: Step, cmd: string): Promise<ShellResult | null> => {
      const known = p.original.get(cmd);
      if (known) return known;
      const rebuild = s.kind === 'test' ? builds : [];
      try {
        const r = await swapped(root, p.backup, was, async () => {
          for (const b of rebuild) if (!(await go(b.cmd))) return null;
          return go(cmd);
        });
        if (r) p.original.set(cmd, r);
        return r;
      } finally {
        for (const b of rebuild) await p.run(b.cmd, 60_000);
      }
    };

    /**
     * The existing tests as they were, on the changed code. A model told that it broke a test can edit the test: the
     * suite then passes and the breakage is handed in (27B, eslint: six tests). New test files are out of the way, as
     * they may need what the model added to an existing helper.
     */
    const originalTests = async (s: Step): Promise<string | null> => {
      const tests = new Map([...was].filter(([f]) => TESTS.test(f)));
      const edited = [...tests].filter(([, bytes]) => bytes !== null).map(([f]) => f);
      if (!edited.length) return null;
      const name = `\`${shown(s.cmd)}\` with the existing tests as they were before the change`;
      const late = () => (res.notes.push(`${name} ran out of time`), null);
      const own = s.cmd === PYTEST && edited.every((f) => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(f));
      const cmd = own ? `${PYTEST} ${edited.map((f) => `'${f}'`).join(' ')}` : s.cmd;
      const run = () => swapped(root, `${p.backup}-tests`, tests, () => go(cmd));
      const now = await run();
      if (!now) return late();
      let names: string[] = [];
      let output = now.output;
      if (now.code !== 0) {
        const old = await onOriginal(s, cmd);
        if (!old) return late();
        const before = failures(old.output, root);
        names = [...failures(now.output, root)].filter((n) => !before.has(n));
        if (names.length || old.code === 0) {
          const again = await run();
          if (!again) return late();
          const still = failures(again.output, root);
          names = names.filter((n) => still.has(n)).sort();
          output = again.output;
          if (again.code !== 0 && (names.length || old.code === 0)) {
            const what = names.length ? list(names) : `  ${tail(plain(output), 1200)}`;
            res.notes.push(`existing tests that the author edited FAIL in their original form with this change, and pass on the original code:\n${what}`);
            const keys = names.length ? names : [cmd];
            if (keys.every((k) => p.asked.has(k))) return null;
            for (const k of keys) p.asked.add(k);
            return `You changed existing tests (${edited.slice(0, 10).join(', ')}). In their original form, these pass on the original code and fail with your change:\n${what}\nFor each one: does the task itself ask for behaviour the original test forbids? If so, keep your edit and say why in your finish summary. If not, your code breaks something that worked: put the original test back (\`git show ${base.slice(0, 12)}:<file>\` shows it) and fix the code.`;
          }
        }
      }
      res.notes.push(`${name}: nothing new fails`);
      return null;
    };

    const broken: string[] = [];
    const edits: string[] = [];
    const tryOriginalTests = async (s: Step) => {
      const found = s.kind === 'test' ? await originalTests(s) : null;
      if (found) edits.push(found);
    };
    for (const s of steps) {
      const name = `\`${shown(s.cmd)}\``;
      if (p.slow.has(s.cmd)) {
        res.notes.push(`${name} takes too long to run here`);
        continue;
      }
      const late = () => res.notes.push(`${name} ran out of time`);
      const now = await go(s.cmd);
      if (!now) {
        // Only a command that had most of the time to itself is slow; one that came last was just late.
        if (end - Date.now() < 5_000 && (res.steps.at(-1)?.ms ?? 0) > p.budgetMs / 2) p.slow.add(s.cmd);
        late();
        continue;
      }
      if (now.code === 0) {
        res.notes.push(`${name} passes`);
        await tryOriginalTests(s);
        continue;
      }
      let names = [...failures(now.output, root)];
      let cmd = s.cmd;
      let old: ShellResult | null;
      const files = s.cmd === PYTEST ? [...new Set(names.map((n) => n.split('::')[0]!))].filter((f) => f.endsWith('.py')).sort().slice(0, CHECKS.files) : [];
      if (files.length) {
        // Only the files that failed; pytest refuses the whole command when one of them is not there.
        const there = files.filter((f) => (was.has(f) ? was.get(f) !== null : existsSync(join(root, f))));
        cmd = `${PYTEST} ${files.map((f) => `'${f}'`).join(' ')}`;
        old = there.length ? await onOriginal(s, `${PYTEST} ${there.map((f) => `'${f}'`).join(' ')}`) : { code: 0, output: '', timedOut: false };
      } else old = await onOriginal(s, s.cmd);
      if (!old) {
        late();
        continue;
      }
      const before = failures(old.output, root);
      const same = () =>
        res.notes.push(before.size ? `${name} fails only where the original code fails too` : `${name} fails with the original code too; which tests fail could not be read, so a new failure may be hidden`);
      names = names.filter((n) => !before.has(n));
      if (!names.length && old.code !== 0) {
        same();
        await tryOriginalTests(s);
        continue;
      }
      let output = now.output;
      let code = now.code;
      if (s.kind === 'test') {
        // Once more, so that a test that fails now and then is not blamed on the change.
        const again = await go(cmd);
        if (!again) {
          late();
          continue;
        }
        const still = failures(again.output, root);
        names = names.filter((n) => still.has(n));
        if (again.code === 0 || (!names.length && old.code !== 0)) {
          same();
          await tryOriginalTests(s);
          continue;
        }
        output = again.output;
        code = again.code;
      }
      names.sort();
      res.notes.push(`${name} FAILS with this change and not without it${names.length ? `:\n${list(names)}` : ''}`);
      // A type error's own line says where it is; anything else needs the end of the output.
      const bare = new Set(names.map((n) => n.replace(/ \(\d+\)$/, '')));
      const errors = s.kind === 'types' ? plain(output).split('\n').filter((l) => /\berror\b/i.test(l) && [...failures(l, root)].some((n) => bare.has(n))) : [];
      const what = names.length ? `, new with your change${errors.length > names.length ? ' (where one message is listed more than once, some of its lines are old)' : ''}:\n${list(errors.length ? errors : names)}` : '';
      broken.push(`${name} (exit ${code})${what}${errors.length ? '' : `\nIts output ends:\n${tail(plain(output), 1800)}`}`);
    }
    if (broken.length) {
      edits.unshift(`The project's own checks were run on the original code and with your change. These fail only with your change:\n\n${broken.join('\n\n')}\n\nFix the code or, where your own new test is wrong, the test. Change an existing test only if the task asks for the behaviour it forbids. Do not silence a type error with an ignore comment or a cast unless the project does so in the same place.`);
    }
    if (edits.length) res.broken = edits.join('\n\n');
  };
  await swapped(root, `${p.backup}-aside`, new Map(p.aside.map((f) => [f, null])), work);
  return res;
}

/** Sent once, near the end of the time: what still fails, and that nothing new should be started. */
export const wrapUpMessage = (left: number, found: string | null, trial: string[]): string =>
  [
    `TIME: about ${left} minute${left === 1 ? ' is' : 's are'} left. When the time is up, the files are handed in as they are. Start nothing new: complete what is half done, make sure every test you added passes, then call finish.`,
    found ?? '',
    trial.length ? `${trial.join(', ')} will be moved out of the project when the run ends; do not spend time on deleting ${trial.length === 1 ? 'it' : 'them'}. If the task needs ${trial.length === 1 ? 'it' : 'one'} in the project, start your finish summary with "KEEP: " and the path.` : '',
  ].filter(Boolean).join('\n\n');
