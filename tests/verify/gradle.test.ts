import { expect, test } from 'bun:test';
import { parseTestOutput } from '../../src/verify/runners';

test('gradle console output counts PASSED and FAILED test lines', () => {
  const out = [
    '> Task :compileJava',
    '> Task :test',
    '',
    'AffineCipherTest > encodeYes() PASSED',
    '',
    'AffineCipherTest > encodeNo() FAILED',
    '    org.opentest4j.AssertionFailedError: expected: <a> but was: <b>',
    '',
    '2 tests completed, 1 failed',
    '',
    '> Task :test FAILED',
  ].join('\n');
  const r = parseTestOutput(out);
  expect(r).toMatchObject({ framework: 'gradle', collected: 2, passed: 1, failed: 1 });
  expect(r!.failureText).toContain('encodeNo');
});

test('a gradle task line alone is not a test result', () => {
  expect(parseTestOutput('> Task :test FAILED\nBUILD FAILED')).toBeNull();
});
