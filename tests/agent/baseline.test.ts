import { describe, expect, test } from 'bun:test';
import { compareRuns, failingTests } from '../../src/agent/baseline';

const run = (output: string, code = 1) => ({ code, output, timedOut: false });

describe('baseline comparison', () => {
  test('reads failing test ids from pytest, unittest/Django and sympy output', () => {
    const out = [
      'FAILED tests/test_a.py::test_one - AssertionError',
      'tests/test_a.py::test_two FAILED',
      'ERROR: test_three (app.tests.FooTests)',
      'FAIL: test_four (app.tests.FooTests.test_four)',
      '________ sympy/core/tests/test_x.py:test_five ________',
      'tests/test_a.py::test_ok PASSED',
    ].join('\n');
    expect([...failingTests(out)].sort()).toEqual([
      'sympy/core/tests/test_x.py:test_five',
      'test_four (app.tests.FooTests.test_four)',
      'test_three (app.tests.FooTests)',
      'tests/test_a.py::test_one',
      'tests/test_a.py::test_two',
    ]);
  });

  test('reports newly failing, fixed and pre-existing failures separately', () => {
    const before = run('FAILED t.py::test_old\nFAILED t.py::test_bug');
    const after = run('FAILED t.py::test_old\nFAILED t.py::test_new');
    const out = compareRuns('pytest t.py', before, after);
    expect(out).toContain('Newly failing with your change (1); fix the code, not the tests:\n  t.py::test_new');
    expect(out).toContain('Fixed by your change (1):\n  t.py::test_bug');
    expect(out).toContain('Failing on the original code too (1)');
  });

  test('nothing newly failing says so', () => {
    expect(compareRuns('pytest t.py', run('FAILED t.py::test_bug'), run('3 passed', 0))).toContain('Newly failing with your change: none.');
  });
});
