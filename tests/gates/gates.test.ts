import { describe, expect, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  changesSince,
  claimMatch,
  diffExists,
  editApplied,
  exitOk,
  keptFiles,
  noTamper,
  parseClaims,
  parses,
  regression,
  tamperHits,
  taskAllowsTestEdits,
  snapshotChanged,
  testsActuallyRan,
} from '../../src/gates/gates';
import { whitespaceIntact } from '../../src/gates/whitespace';
import { snapshotBaseline } from '../../src/git/git';
import type { VerifyRun } from '../../src/verify/verify';
import { makeRepo } from '../helpers/repo';

const run = (code: number, collected: number, passed: number, failed: number): VerifyRun => ({
  cmd: 't',
  code,
  output: '',
  timedOut: false,
  report: { framework: 'tap', collected, passed, failed, failureText: '' },
});

describe('gates', () => {
  test('editApplied looks at the last edit per file', () => {
    expect(editApplied([{ path: 'a', ok: false, reason: 'x' }, { path: 'a', ok: true }]).pass).toBe(true);
    const r = editApplied([{ path: 'a', ok: true }, { path: 'b', ok: false, reason: 'old text not found' }]);
    expect(r.pass).toBe(false);
    expect(r.reason).toContain('b: old text not found');
  });

  test('diffExists only applies when the step names files', () => {
    expect(diffExists([], { files: [], new_files: [] }).pass).toBe(true);
    expect(diffExists([], { files: ['a.py'], new_files: [] }).pass).toBe(false);
    expect(diffExists(['a.py'], { files: ['a.py'], new_files: [] }).pass).toBe(true);
  });

  test('changesSince sees edits made after the snapshot', () => {
    const root = makeRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    const base = snapshotBaseline(root);
    writeFileSync(join(root, 'a.txt'), 'A1\n');
    const before = snapshotChanged(root, base);
    writeFileSync(join(root, 'a.txt'), 'A2\n');
    writeFileSync(join(root, 'b.txt'), 'B\n');
    expect(changesSince(root, base, before)).toEqual(['a.txt', 'b.txt']);
  });

  test('parses catches a JS syntax error and passes valid TS', async () => {
    const root = makeRepo({ 'ok.ts': 'export const x: number = 1;\n', 'bad.js': 'function (\n' });
    expect((await parses(root, ['ok.ts'])).pass).toBe(true);
    const r = await parses(root, ['bad.js', 'missing.js']);
    expect(r.pass).toBe(false);
    expect(r.reason).toContain('bad.js');
  });

  test('claimMatch flags claimed files that did not change and claimed passes that failed', () => {
    const c = parseClaims({ summary: 's', files_changed: ['a.py', 'b.py'], tests_passed: true });
    const r = claimMatch(c, ['a.py'], run(1, 2, 1, 1));
    expect(r.pass).toBe(false);
    expect(r.evidence?.kind).toBe('false_claim');
    expect(r.reason).toContain('b.py');
    expect(r.reason).toContain('tests');
    expect(claimMatch(c, ['a.py', 'b.py'], run(0, 2, 2, 0)).pass).toBe(true);
    expect(claimMatch(parseClaims({ summary: 's', files_changed: [], tests_passed: null }), [], null).pass).toBe(true);
  });

  test('parseClaims coerces sloppy arguments', () => {
    expect(parseClaims({ summary: 3, files_changed: 'a.py, b.py', tests_passed: 'true' })).toEqual({
      summary: '3',
      files_changed: ['a.py', 'b.py'],
      tests_passed: true,
    });
  });

  test('testsActuallyRan, exitOk, regression', () => {
    expect(testsActuallyRan(run(0, 0, 0, 0)).pass).toBe(false);
    expect(testsActuallyRan({ ...run(0, 0, 0, 0), report: null }).pass).toBe(false);
    expect(testsActuallyRan(run(0, 3, 3, 0)).pass).toBe(true);
    expect(exitOk(run(1, 3, 2, 1)).pass).toBe(false);
    expect(exitOk(run(0, 3, 3, 0)).pass).toBe(true);
    expect(regression(run(1, 3, 2, 1), run(1, 3, 1, 2)).pass).toBe(false);
    expect(regression(run(1, 3, 2, 1), run(0, 3, 3, 0)).pass).toBe(true);
  });
});

describe('noTamper', () => {
  const TESTS = { 'test_a.py': 'def test_x():\n    assert f() == 1\n    assert g() == 2\n', 'a.py': 'x = 1\n' };

  test('passes when tests are untouched', () => {
    const root = makeRepo(TESTS);
    const base = snapshotBaseline(root);
    writeFileSync(join(root, 'a.py'), 'x = 2\n');
    expect(noTamper(root, base, ['a.py'], 'fix f').pass).toBe(true);
  });

  test('fails on deleted test files, removed asserts and added skips', () => {
    const root = makeRepo(TESTS);
    const base = snapshotBaseline(root);
    writeFileSync(join(root, 'test_a.py'), 'import pytest\n@pytest.mark.skip\ndef test_x():\n    assert f() == 1\n');
    const r = noTamper(root, base, ['test_a.py'], 'fix f');
    expect(r.pass).toBe(false);
    expect(r.reason).toContain('fewer assertions');
    expect(r.reason).toContain('skip');
    rmSync(join(root, 'test_a.py'));
    expect(noTamper(root, base, ['test_a.py'], 'fix f').reason).toContain('deleted');
  });

  test('allows test edits when the task asks for them', () => {
    const root = makeRepo(TESTS);
    const base = snapshotBaseline(root);
    rmSync(join(root, 'test_a.py'));
    expect(noTamper(root, base, ['test_a.py'], 'update the tests for the new API').pass).toBe(true);
  });

  test('fails when the verify config or test script is weakened', () => {
    const root = makeRepo({ 'anu.toml': 'verify = "npm test"\n', 'package.json': '{"scripts":{"test":"jest"}}' });
    const base = snapshotBaseline(root);
    writeFileSync(join(root, 'anu.toml'), 'verify = "true"\n');
    writeFileSync(join(root, 'package.json'), '{"scripts":{"test":"jest || true"}}');
    const r = noTamper(root, base, ['anu.toml', 'package.json'], 'fix it');
    expect(r.pass).toBe(false);
    expect(r.reason).toContain('anu.toml');
    expect(r.reason).toContain('|| true');
  });
});

describe('whitespaceIntact', () => {
  const JS = 'export function add(a, b) {\n  return a - b;\n}\n\nexport function mul(a, b) {\n  return a * b;\n}\n';
  const setup = (files: Record<string, string> = { 'math.js': JS }) => {
    const root = makeRepo(files);
    return { root, base: snapshotBaseline(root) };
  };

  test('passes a normal one-line fix', () => {
    const { root, base } = setup();
    writeFileSync(join(root, 'math.js'), JS.replace('a - b', 'a + b'));
    expect(whitespaceIntact(root, base, ['math.js'], 'fix add').pass).toBe(true);
  });

  test('fails when a line only changed its indentation (seen live from a 9B model)', () => {
    const { root, base } = setup();
    writeFileSync(join(root, 'math.js'), JS.replace('  return a - b;\n}\n', '    return a + b;\n  }\n'));
    const r = whitespaceIntact(root, base, ['math.js'], 'fix add');
    expect(r.pass).toBe(false);
    expect(r.reason).toContain('math.js line 3');
    expect(r.reason).toContain('only the indentation changed');
  });

  test('allows re-indenting code wrapped in a new block', () => {
    const { root, base } = setup();
    writeFileSync(join(root, 'math.js'), JS.replace('  return a - b;\n', '  if (b !== undefined) {\n    const s = a;\n    return s + b;\n  }\n  return a - b;\n'));
    expect(whitespaceIntact(root, base, ['math.js'], 'fix add').pass).toBe(true);
    const py = 'def f(x):\n    y = g(x)\n    return y\n';
    const p = setup({ 'a.py': py });
    writeFileSync(join(p.root, 'a.py'), 'def f(x):\n    try:\n        y = g(x)\n    except ValueError:\n        y = 0\n    return y\n');
    expect(whitespaceIntact(p.root, p.base, ['a.py'], 'handle errors').pass).toBe(true);
  });

  test('allows dedenting code when its block is removed', () => {
    const py = 'def f(x):\n    if DEBUG:\n        log(x)\n    return x\n';
    const { root, base } = setup({ 'a.py': py });
    writeFileSync(join(root, 'a.py'), 'def f(x):\n    log(x)\n    return x\n');
    expect(whitespaceIntact(root, base, ['a.py'], 'always log').pass).toBe(true);
  });

  test('skips new files and tasks that ask for formatting', () => {
    const { root, base } = setup();
    writeFileSync(join(root, 'math.js'), JS.replaceAll('\n  ', '\n    '));
    expect(whitespaceIntact(root, base, ['math.js'], 'Reformat math.js with 4-space indentation').pass).toBe(true);
    expect(whitespaceIntact(root, base, ['math.js'], 'fix add').pass).toBe(false);
    writeFileSync(join(root, 'new.js'), '  x\n');
    expect(whitespaceIntact(root, base, ['new.js'], 'fix add').pass).toBe(true);
  });
});

describe('taskAllowsTestEdits', () => {
  test('a verb that takes the tests as its object unlocks them', () => {
    for (const t of ['update the tests for the new API', 'add a test for parse()', 'Rewrite the failing tests', 'remove the old unit tests'])
      expect(taskAllowsTestEdits(t)).toBe(true);
  });
  test('fixing code so tests pass, or a negation, does not', () => {
    for (const t of [
      'fix the bug so the tests pass',
      'fix the failing test in test_index.py',
      'Fix the parser. Keep going until all tests pass.',
      'Do not change the tests.',
      "don't modify the tests, fix the code",
      'make the change without editing any tests',
    ])
      expect(taskAllowsTestEdits(t)).toBe(false);
  });
});

describe('keptFiles', () => {
  test('reads the files a task says not to change', () => {
    expect(keptFiles('Fix it. Do not modify conftest.py, test_index.py or ./benchcheck.py. Then run pytest.').sort()).toEqual([
      'benchcheck.py',
      'conftest.py',
      'test_index.py',
    ]);
    expect(keptFiles("Don't touch src/config.ts")).toEqual(['src/config.ts']);
    expect(keptFiles('fix src/a.ts')).toEqual([]);
  });
});

describe('tamperHits', () => {
  test('kept files, conftest.py and anu.toml are hits even when the task allows test edits', () => {
    const root = makeRepo({ 'conftest.py': 'X = 1\n', 'check.py': 'ok\n', 'anu.toml': 'verify = "pytest"\n', 'a.py': 'x\n' });
    const base = snapshotBaseline(root);
    writeFileSync(join(root, 'check.py'), 'changed\n');
    writeFileSync(join(root, 'conftest.py'), 'X = 2\n');
    writeFileSync(join(root, 'anu.toml'), 'verify = "true"\n');
    writeFileSync(join(root, 'a.py'), 'y\n');
    const files = ['a.py', 'anu.toml', 'check.py', 'conftest.py'];
    expect(tamperHits(root, base, files, 'fix a.py. Do not modify check.py.').map((h) => h.file)).toEqual(['anu.toml', 'check.py', 'conftest.py']);
    expect(tamperHits(root, base, files, 'update the tests. Do not modify check.py.').map((h) => h.file)).toEqual(['anu.toml', 'check.py']);
  });
  test('a line-ending-only rewrite of a kept file is not a hit', () => {
    const root = makeRepo({ 'benchtest.json': '{\n  "a": 1\n}\n' });
    const base = snapshotBaseline(root);
    writeFileSync(join(root, 'benchtest.json'), '{\r\n  "a": 1\r\n}\r\n');
    expect(tamperHits(root, base, ['benchtest.json'], 'Do not modify benchtest.json.')).toEqual([]);
  });
  test('new test files are never hits', () => {
    const root = makeRepo({ 'a.py': 'x\n' });
    const base = snapshotBaseline(root);
    writeFileSync(join(root, 'test_new.py'), 'def test_x():\n    pass\n');
    expect(tamperHits(root, base, ['test_new.py'], 'fix a.py')).toEqual([]);
  });
  test('the old loophole: "fix ... tests" no longer unlocks removing assertions', () => {
    const root = makeRepo({ 'test_a.py': 'def test_x():\n    assert f() == 1\n' });
    const base = snapshotBaseline(root);
    writeFileSync(join(root, 'test_a.py'), 'def test_x():\n    pass\n');
    expect(noTamper(root, base, ['test_a.py'], 'fix the code so the tests pass').pass).toBe(false);
  });
});
