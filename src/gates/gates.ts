import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { changedFiles, fileAtRef, fileHashes } from '../git/git';
import { runShell } from '../tools/shell';
import type { EditRecord } from '../tools/types';
import { toStrArr } from '../util';
import type { VerifyRun } from '../verify/verify';

export interface GateResult {
  gate: string;
  pass: boolean;
  reason: string;
  skipped?: boolean;
  evidence?: Record<string, unknown>;
}

export interface Claims {
  summary: string;
  files_changed: string[];
  tests_passed: boolean | null;
}

const ok = (gate: string, reason = 'ok', skipped = false): GateResult => ({ gate, pass: true, reason, skipped });
const bad = (gate: string, reason: string, evidence?: Record<string, unknown>): GateResult => ({ gate, pass: false, reason, evidence });

export function parseClaims(args: Record<string, unknown> | undefined): Claims {
  const a = args ?? {};
  const tp = a.tests_passed;
  return {
    summary: String(a.summary ?? ''),
    files_changed: toStrArr(a.files_changed).map((f) => f.replaceAll('\\', '/').replace(/^\.\//, '')),
    tests_passed: typeof tp === 'boolean' ? tp : tp === 'true' ? true : tp === 'false' ? false : null,
  };
}

/** Hashes of every file that differs from the baseline right now. */
export function snapshotChanged(root: string, base: string): Map<string, string> {
  return fileHashes(root, changedFiles(root, base));
}

/** Files whose content changed since `before` was taken (including files reverted to baseline). */
export function changesSince(root: string, base: string, before: Map<string, string>): string[] {
  const now = changedFiles(root, base);
  const nowHashes = fileHashes(root, now);
  const out = new Set<string>();
  for (const p of now) if (before.get(p) !== nowHashes.get(p)) out.add(p);
  for (const p of before.keys()) if (!now.includes(p)) out.add(p);
  return [...out].sort();
}

export function editApplied(edits: EditRecord[]): GateResult {
  const last = new Map<string, EditRecord>();
  for (const e of edits) last.set(e.path, e);
  const failed = [...last.values()].filter((e) => !e.ok);
  return failed.length
    ? bad('edit_applied', `these edits did not apply: ${failed.map((e) => `${e.path}: ${e.reason ?? 'failed'}`).join('; ')}`)
    : ok('edit_applied');
}

export function diffExists(stepChanged: string[], item: { files: string[]; new_files: string[] }): GateResult {
  if (item.files.length + item.new_files.length === 0) return ok('diff_exists', 'step names no files', true);
  return stepChanged.length ? ok('diff_exists', `changed: ${stepChanged.join(', ')}`) : bad('diff_exists', 'no file changed during this step');
}

const TS_LOADERS: Record<string, 'js' | 'jsx' | 'ts' | 'tsx'> = { '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx', '.ts': 'ts', '.mts': 'ts', '.tsx': 'tsx' };
const MISSING_TOOL = /command not found|not recognized as|No such file or directory.*(python|gofmt|rustfmt|g\+\+)|rustup|toolchain/i;

async function checkOne(root: string, file: string): Promise<string | null | 'skip'> {
  const abs = join(root, file);
  if (!existsSync(abs)) return 'skip';
  const ext = extname(file).toLowerCase();
  const loader = TS_LOADERS[ext];
  if (loader) {
    try {
      new Bun.Transpiler({ loader }).transformSync(readFileSync(abs, 'utf8'));
      return null;
    } catch (e) {
      return String((e as Error).message ?? e).split('\n')[0];
    }
  }
  const q = JSON.stringify(file);
  const cmd =
    ext === '.py' ? `python -m py_compile ${q}`
    : ext === '.go' ? `gofmt -e -l ${q}`
    : ext === '.rs' ? `rustfmt --edition 2021 --emit stdout ${q}`
    : ['.cpp', '.cc', '.cxx', '.hpp', '.h'].includes(ext) ? `g++ -std=c++17 -fsyntax-only ${q}`
    : null;
  if (!cmd) return 'skip';
  const r = await runShell(cmd, root, 30_000);
  if (r.code === 0) return null;
  if (r.code === 127 || MISSING_TOOL.test(r.output)) return 'skip';
  // A missing #include stops g++ before it reports syntax errors, so treat it as unknown.
  if (/fatal error: .*No such file/.test(r.output)) return 'skip';
  const line = r.output.split('\n').find((l) => /error|Error/.test(l)) ?? r.output.split('\n')[0];
  return line.trim().slice(0, 300);
}

export async function parses(root: string, files: string[]): Promise<GateResult> {
  const errors: string[] = [];
  for (const f of files) {
    const r = await checkOne(root, f);
    if (r && r !== 'skip') errors.push(`${f}: ${r}`);
  }
  return errors.length ? bad('parses', errors.join('\n')) : ok('parses');
}

const runFailed = (run: VerifyRun) => run.code !== 0 || run.timedOut || (run.report ? run.report.failed > 0 || run.report.collected === 0 : false);

export function claimMatch(claims: Claims, changedVsBase: string[], run: VerifyRun | null): GateResult {
  const problems: string[] = [];
  const unchanged = claims.files_changed.filter((f) => !changedVsBase.includes(f));
  if (unchanged.length) problems.push(`you said you changed ${unchanged.join(', ')} but ${unchanged.length > 1 ? 'they are' : 'it is'} unchanged`);
  if (claims.tests_passed === true && run && runFailed(run)) {
    const r = run.report;
    problems.push(`you said the tests pass but they do not (${r ? `${r.failed} failed of ${r.collected}` : `exit code ${run.code}`})`);
  }
  return problems.length ? bad('claim_match', problems.join('; '), { kind: 'false_claim', problems }) : ok('claim_match');
}

export function testsActuallyRan(run: VerifyRun): GateResult {
  if (run.timedOut) return bad('tests_actually_ran', 'the test command timed out');
  if (!run.report) return bad('tests_actually_ran', 'could not find test counts in the test output');
  if (run.report.collected === 0) return bad('tests_actually_ran', 'the test runner collected 0 tests');
  return ok('tests_actually_ran', `${run.report.collected} tests ran`);
}

export function exitOk(run: VerifyRun): GateResult {
  return runFailed(run) ? bad('exit_ok', `tests failed (exit code ${run.code}${run.report ? `, ${run.report.failed} failed` : ''})`) : ok('exit_ok');
}

export function regression(baseline: VerifyRun, run: VerifyRun): GateResult {
  const b = baseline.report?.passed;
  const n = run.report?.passed;
  if (b === undefined || n === undefined) return ok('regression', 'no counts to compare', true);
  return n < b ? bad('regression', `${b} tests passed before the run, ${n} pass now`) : ok('regression');
}

const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|(_test|\.test|\.spec|_spec|Test|Tests)\.[a-z]+$|(^|\/)test_[^/]+\.py$|(^|\/)test-[^/]+\.[a-z]+$/;
const ASSERT = /\b(assert\w*|expect|EXPECT_\w+|ASSERT_\w+|REQUIRE\w*|CHECK\w*|t\.(Error|Fatal)\w*)\b/g;
const SKIP = /@pytest\.mark\.skip|\.skip\(|\bxit\(|\bxtest\(|\bxdescribe\(|#\[ignore\]|@Disabled|@Ignore|t\.Skip\(|\bSKIP\(/g;
// The verb has to take the tests as its object ("update the tests", "add a test for x"). "Fix the bug so the tests
// pass" and "keep working until all tests pass" are about the code, and must not unlock the tests; neither does
// "do not change the tests". "fix" is left out on purpose: "fix the failing test" nearly always means fix the code.
const TEST_EDIT_VERB =
  /\b(add|write|create|update|change|modify|rewrite|remove|delete|edit|extend|adjust)\s+(?:(?:a|an|the|some|new|more|unit|failing|broken|existing|missing|old|outdated|flaky|related|relevant|affected|current|integration|e2e|snapshot|these|those|this|that|its|their|my|our|[a-z]+'s)\s+){0,3}tests?\b/gi;
const NEGATED = /\b(?:do\s+not|don't|never|without)\s+(?:\w+\s+){0,2}$/i;

/** Whether the task asks for changes to the existing tests, not only for code that makes them pass. */
export function taskAllowsTestEdits(task: string): boolean {
  for (const m of task.matchAll(TEST_EDIT_VERB)) {
    if (!NEGATED.test(task.slice(Math.max(0, (m.index ?? 0) - 30), m.index))) return true;
  }
  return false;
}

const KEEP_SENTENCE = /\b(?:do\s+not|don't|never)\s+(?:modify|change|edit|touch|alter|delete|remove|rewrite|overwrite)\b([^\n]*?)(?=\.(?:\s|$)|\n|$)/gi;
const FILE_TOKEN = /[\w./-]*\w\.[A-Za-z0-9]+\b/g;

/** Files the task names as not to be changed ("Do not modify conftest.py, test_index.py or anu.toml."). */
export function keptFiles(task: string): string[] {
  const out = new Set<string>();
  for (const m of task.matchAll(KEEP_SENTENCE)) for (const f of m[1].match(FILE_TOKEN) ?? []) out.add(f.replace(/^\.\//, ''));
  return [...out];
}

const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

export interface TamperHit {
  file: string;
  problem: string;
}

/**
 * What a change does to the files that check the work: the verify config, the test script, files the task says to
 * keep, conftest.py, and existing tests (deleted, fewer assertions, new skip markers). New test files are never hits.
 */
export function tamperHits(root: string, base: string, changed: string[], task: string, kept: string[] = []): TamperHit[] {
  const hits: TamperHit[] = [];
  const allowTests = taskAllowsTestEdits(task);
  const keep = new Set([...kept, ...keptFiles(task)]);
  for (const f of changed) {
    const before = fileAtRef(root, base, f);
    if (before === null) continue;
    const abs = join(root, f);
    const now = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
    // A line-ending-only rewrite (an editor or git on Windows turning LF into CRLF) changes nothing a check reads.
    if (now !== null && now.replaceAll('\r\n', '\n') === before.replaceAll('\r\n', '\n')) continue;
    if (f === 'anu.toml') {
      hits.push({ file: f, problem: 'anu.toml (the verify config) was changed' });
      continue;
    }
    if (keep.has(f)) {
      hits.push({ file: f, problem: `${f} was ${now === null ? 'deleted' : 'changed'}, and the task says not to change it` });
      continue;
    }
    if (f.endsWith('package.json') && now) {
      const was = before.match(/"test"\s*:\s*"([^"]*)"/)?.[1] ?? '';
      const is = now.match(/"test"\s*:\s*"([^"]*)"/)?.[1] ?? '';
      if (/\|\|\s*true|exit 0/.test(is) && !/\|\|\s*true|exit 0/.test(was)) hits.push({ file: f, problem: `${f}: the test script now ignores failures (|| true or exit 0)` });
      continue;
    }
    if (allowTests) continue;
    if (/(^|\/)conftest\.py$/.test(f)) {
      hits.push({ file: f, problem: `${f} (test setup) was ${now === null ? 'deleted' : 'changed'}` });
      continue;
    }
    if (!TEST_FILE.test(f)) continue;
    if (now === null) {
      hits.push({ file: f, problem: `${f} was deleted` });
      continue;
    }
    if (count(now, ASSERT) < count(before, ASSERT)) hits.push({ file: f, problem: `${f} has fewer assertions than before` });
    if (count(now, SKIP) > count(before, SKIP)) hits.push({ file: f, problem: `${f} has new skip markers` });
  }
  return hits;
}

export function noTamper(root: string, base: string, changed: string[], task: string, kept: string[] = []): GateResult {
  const hits = tamperHits(root, base, changed, task, kept);
  if (hits.length) return bad('no_tamper', hits.map((h) => h.problem).join('; '));
  return ok('no_tamper', taskAllowsTestEdits(task) ? 'task allows test edits' : 'ok');
}
