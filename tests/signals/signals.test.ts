import { describe, expect, test } from 'bun:test';
import { budgetExceeded, jaccard, missingReferents, samplesDisagree, scopeCreep, trigger } from '../../src/signals/signals';
import { makeRepo } from '../helpers/repo';

describe('missingReferents', () => {
  const root = makeRepo({ 'utils/dates.py': 'def parse_date(s):\n    return s\n', 'README.md': '' });

  test('finds nothing when the files and symbols exist', () => {
    expect(missingReferents(root, 'Fix `parse_date` in utils/dates.py')).toEqual([]);
  });

  test('matches a bare file name anywhere in the tree', () => {
    expect(missingReferents(root, 'The bug is in dates.py')).toEqual([]);
  });

  test('reports missing files, then missing symbols', () => {
    expect(missingReferents(root, 'Fix `frob_nicate` in helpers.py')).toEqual(['helpers.py', 'frob_nicate']);
  });

  test('skips things the task asks to create', () => {
    expect(missingReferents(root, 'Create a new file report.py with a `make_report()` function')).toEqual([]);
  });

  test('ignores backticked plain words such as commands', () => {
    expect(missingReferents(root, 'Run `pytest` after the change')).toEqual([]);
  });
});

describe('ambiguity', () => {
  test('jaccard is 1 for identical text and low for unrelated text', () => {
    expect(jaccard('Make add return the sum', 'make add return the sum')).toBe(1);
    expect(jaccard('Make add return the sum', 'Rewrite the parser in Rust')).toBeLessThan(0.35);
  });

  test('samplesDisagree compares every pair', () => {
    expect(samplesDisagree(['Fix add to return the sum', 'Fix add so it returns the sum'])).toBe(false);
    expect(samplesDisagree(['Fix add to return the sum', 'Port the module to TypeScript'])).toBe(true);
  });
});

describe('scopeCreep', () => {
  test('flags three or more unplanned files', () => {
    const r = scopeCreep(['a.py', 'x.py', 'y.py', 'z.py'], ['a.py'], 10, 400);
    expect(r?.unplanned).toEqual(['x.py', 'y.py', 'z.py']);
    expect(r?.reason).toContain('not in the plan');
  });

  test('flags a diff over the line budget', () => {
    expect(scopeCreep(['a.py'], ['a.py'], 900, 400)?.reason).toContain('900 lines');
  });

  test('passes small planned diffs', () => {
    expect(scopeCreep(['a.py', 'b.py'], ['a.py'], 30, 400)).toBeNull();
  });
});

test('budgetExceeded fires at 80% of the wall time', () => {
  expect(budgetExceeded(0, 1000, 799)).toBe(false);
  expect(budgetExceeded(0, 1000, 800)).toBe(true);
});

test('trigger defaults to the first option', () => {
  expect(trigger('stall', 'stuck', ['Replan', 'Stop here'])).toEqual({
    kind: 'stall',
    summary: 'stuck',
    options: ['Replan', 'Stop here'],
    default: 'Replan',
    tried: [],
  });
});
