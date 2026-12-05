import { describe, expect, test } from 'bun:test';
import { firstErrors, outputHeader } from '../../src/agent/shape';

describe('outputHeader', () => {
  test('leads with the test count and the change', () => {
    expect(outputHeader(1, 'Tests: 2 failed, 5 passed, 7 total', { passed: 3, total: 7 })).toBe('Summary: 5/7 tests pass (+2 since the last run).\n');
  });
  test('without a count, lists the first compiler errors once each', () => {
    const out = [
      'Compiling x',
      'error[E0425]: cannot find value `n` in this scope',
      '  --> src/lib.rs:3:5',
      'error[E0425]: cannot find value `n` in this scope',
      'error[E0308]: mismatched types',
      'src/Foo.java:4: error: cannot find symbol',
      'error: aborting',
    ].join('\n');
    expect(firstErrors(out)).toEqual([
      'error[E0425]: cannot find value `n` in this scope',
      'error[E0308]: mismatched types',
      'src/Foo.java:4: error: cannot find symbol',
    ]);
    expect(outputHeader(101, out)).toStartWith('No tests ran. First errors:\n  error[E0425]');
  });
  test('says nothing for a clean pass with no count, or noise with no errors', () => {
    expect(outputHeader(0, 'ok')).toBe('');
    expect(outputHeader(1, 'something odd')).toBe('');
  });
});
