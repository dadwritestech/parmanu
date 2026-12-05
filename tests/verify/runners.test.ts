import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { condenseFailures, parseJUnitXmlDir, parseTestOutput } from '../../src/verify/runners';

const counts = (out: string) => {
  const r = parseTestOutput(out);
  return r && [r.framework, r.collected, r.passed, r.failed];
};

describe('parseTestOutput', () => {
  test('pytest', () => {
    const out = [
      'collected 3 items',
      'PASSED test_a.py::test_one',
      'FAILED test_a.py::test_two - assert 1 == 2',
      'E       assert 1 == 2',
      '========= 1 failed, 2 passed in 0.12s =========',
    ].join('\n');
    expect(counts(out)).toEqual(['pytest', 3, 2, 1]);
    expect(parseTestOutput(out)!.failureText).toContain('assert 1 == 2');
  });

  test('pytest with nothing collected', () => {
    expect(counts('collected 0 items\n======== no tests ran in 0.01s ========')).toEqual(['pytest', 0, 0, 0]);
  });

  test('cargo sums every test result line', () => {
    const out = 'test result: ok. 3 passed; 0 failed; 0 ignored\ntest result: FAILED. 1 passed; 2 failed; 0 ignored';
    expect(counts(out)).toEqual(['cargo', 6, 4, 2]);
  });

  test('jest', () => {
    expect(counts('Tests:       1 failed, 4 passed, 5 total')).toEqual(['jest', 5, 4, 1]);
  });

  test('vitest', () => {
    expect(counts(' Tests  1 failed | 4 passed (5)')).toEqual(['vitest', 5, 4, 1]);
  });

  test('node TAP', () => {
    const out = 'TAP version 13\nok 1 - adds\nnot ok 2 - subs\n# tests 2\n# pass 1\n# fail 1\n';
    expect(counts(out)).toEqual(['tap', 2, 1, 1]);
  });

  test('catch2', () => {
    expect(counts('test cases: 5 | 4 passed | 1 failed')).toEqual(['catch2', 5, 4, 1]);
    expect(counts('All tests passed (12 assertions in 3 test cases)')).toEqual(['catch2', 3, 3, 0]);
  });

  test('ctest', () => {
    expect(counts('67% tests passed, 1 tests failed out of 3')).toEqual(['ctest', 3, 2, 1]);
  });

  test('go -v', () => {
    const out = '=== RUN   TestA\n--- PASS: TestA (0.00s)\n=== RUN   TestB\n--- FAIL: TestB (0.00s)\nFAIL';
    expect(counts(out)).toEqual(['go', 2, 1, 1]);
  });

  test('unknown output returns null', () => {
    expect(parseTestOutput('BUILD SUCCESSFUL in 3s')).toBeNull();
  });
});

describe('parseJUnitXmlDir', () => {
  test('sums suites written after the given time', () => {
    const dir = mkdtempSync(join(tmpdir(), 'parmanu-junit-'));
    mkdirSync(join(dir, 'test'), { recursive: true });
    writeFileSync(
      join(dir, 'test', 'TEST-A.xml'),
      '<testsuite name="A" tests="3" failures="1" errors="0" skipped="0"><testcase name="x"><failure message="expected 2 but was 3"/></testcase></testsuite>',
    );
    const r = parseJUnitXmlDir(dir, 0)!;
    expect([r.collected, r.passed, r.failed]).toEqual([3, 2, 1]);
    expect(r.failureText).toContain('expected 2 but was 3');
    expect(parseJUnitXmlDir(dir, Date.now() + 60_000)).toBeNull();
  });
});

test('condenseFailures prefers failure text and clips it', () => {
  const r = { framework: 'x', collected: 1, passed: 0, failed: 1, failureText: 'boom '.repeat(1000) };
  const out = condenseFailures(r, 'ignored', 100);
  expect(out.length).toBeLessThanOrEqual(110);
  expect(out).toStartWith('boom');
  expect(condenseFailures(null, 'a\nb\nc', 100)).toBe('a\nb\nc');
});
