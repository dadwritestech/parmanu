import { describe, expect, test } from 'bun:test';
import { countLine, testAhead, testCount, testScore } from '../../src/agent/testcount';

describe('testCount', () => {
  test('jest', () => {
    expect(testCount('Tests:       2 failed, 1 skipped, 8 passed, 11 total\nTime: 1s')).toEqual({ passed: 8, total: 11 });
    expect(testCount('Tests:       3 passed, 3 total')).toEqual({ passed: 3, total: 3 });
  });
  test('cargo sums every test binary', () => {
    const out = 'test result: FAILED. 3 passed; 2 failed; 0 ignored\n...\ntest result: ok. 1 passed; 0 failed; 0 ignored';
    expect(testCount(out)).toEqual({ passed: 4, total: 6 });
  });
  test('cargo: a test binary that crashed has no result line; its per-test lines still count (cwhy r1 rust/doubly-linked-list showed 0/0)', () => {
    const out = [
      'running 0 tests',
      'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
      'running 4 tests',
      'test basics_empty_list ... ok',
      'test basics_push_pop_at_back ... FAILED',
      'test iter ... ok',
      'error: test failed, to rerun pass `--test doubly-linked-list`',
      "  process didn't exit successfully: `/run/x/target/debug/x --include-ignored` (signal: 11, SIGSEGV: invalid memory reference)",
    ].join('\n');
    expect(testCount(out)).toEqual({ passed: 2, total: 3 });
  });
  test('pytest', () => {
    expect(testCount('===== 3 failed, 7 passed in 0.12s =====')).toEqual({ passed: 7, total: 10 });
    expect(testCount('======== 7 passed in 0.10s ========')).toEqual({ passed: 7, total: 7 });
    expect(testCount('=== 1 failed, 2 passed, 1 error in 1.5s ===')).toEqual({ passed: 2, total: 4 });
  });
  test('catch2 and ctest', () => {
    expect(testCount('All tests passed (12 assertions in 5 test cases)')).toEqual({ passed: 5, total: 5 });
    expect(testCount('test cases: 5 | 3 passed | 2 failed\nassertions: 9')).toEqual({ passed: 3, total: 5 });
    expect(testCount('test cases: 4 | 4 failed')).toEqual({ passed: 0, total: 4 });
    expect(testCount('80% tests passed, 1 tests failed out of 5')).toEqual({ passed: 4, total: 5 });
  });
  test('gradle', () => {
    expect(testCount('10 tests completed, 2 failed\nFAILURE: Build failed')).toEqual({ passed: 8, total: 10 });
  });
  test('go -v counts tests and subtests', () => {
    const out = '=== RUN TestA\n--- PASS: TestA (0.00s)\n=== RUN TestB\n    --- FAIL: TestB/x (0.00s)\n    --- PASS: TestB/y (0.00s)\n--- FAIL: TestB';
    expect(testCount(out)).toEqual({ passed: 2, total: 4 });
  });
  test('node --test', () => {
    expect(testCount('ℹ tests 2\nℹ suites 0\nℹ pass 1\nℹ fail 1')).toEqual({ passed: 1, total: 2 });
    expect(testCount('# tests 3\n# pass 3\n# fail 0')).toEqual({ passed: 3, total: 3 });
  });
  test('a compile error has no count', () => {
    expect(testCount('src/lib.rs:3:5: error[E0308]: mismatched types')).toBeNull();
  });
});

describe('testScore', () => {
  test('pass > more passing > fewer passing > no count', () => {
    const pass = testScore(0, '');
    const most = testScore(1, 'Tests: 1 failed, 9 passed, 10 total');
    const some = testScore(1, 'Tests: 5 failed, 5 passed, 10 total');
    const none = testScore(1, 'Tests: 10 failed, 10 total');
    const broken = testScore(1, 'SyntaxError');
    expect(pass > most && most > some && some > none && none > broken).toBe(true);
  });
});

describe('countLine', () => {
  test('shows the change', () => {
    expect(countLine({ passed: 7, total: 12 }, { passed: 5, total: 12 })).toBe('7/12 tests pass (+2 since the last run)');
    expect(countLine({ passed: 7, total: 12 }, { passed: 7, total: 12 })).toBe('7/12 tests pass (no change)');
    expect(countLine(null)).toBeNull();
  });
});

describe('testAhead', () => {
  test('with different totals, the run that passes more tests is ahead, not the one with the higher share', () => {
    expect(testAhead(1, 'Tests: 2 failed, 4 passed, 6 total', 1, 'Tests: 29 failed, 4 passed, 33 total')).toBe(false);
    expect(testAhead(1, 'Tests: 1 failed, 9 passed, 10 total', 1, 'Tests: 25 failed, 8 passed, 33 total')).toBe(true);
  });
  test('with equal totals, a pass, or no count, it falls back to testScore', () => {
    expect(testAhead(1, 'Tests: 1 failed, 9 passed, 10 total', 1, 'Tests: 5 failed, 5 passed, 10 total')).toBe(true);
    expect(testAhead(0, '', 1, 'Tests: 1 failed, 9 passed, 10 total')).toBe(true);
    expect(testAhead(1, 'Tests: 1 failed, 1 passed, 2 total', 1, 'SyntaxError')).toBe(true);
  });
});
