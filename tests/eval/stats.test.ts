import { expect, test } from 'bun:test';
import { mcnemarExact, wilson } from '../../src/eval/stats';

test('wilson interval', () => {
  expect(wilson(0, 0)).toEqual({ lo: 0, hi: 1 });
  const half = wilson(5, 10);
  expect(half.lo).toBeCloseTo(0.2366, 3);
  expect(half.hi).toBeCloseTo(0.7634, 3);
  const all = wilson(10, 10);
  expect(all.lo).toBeCloseTo(0.7225, 3);
  expect(all.hi).toBeCloseTo(1, 6);
  const one = wilson(1, 2);
  expect(one.lo).toBeCloseTo(0.0945, 3);
  expect(one.hi).toBeCloseTo(0.9055, 3);
});

test('exact McNemar p-value', () => {
  expect(mcnemarExact(0, 0)).toBe(1);
  expect(mcnemarExact(1, 0)).toBe(1);
  expect(mcnemarExact(10, 0)).toBeCloseTo(0.001953125, 9);
  expect(mcnemarExact(6, 2)).toBeCloseTo(0.2890625, 9);
  expect(mcnemarExact(2, 6)).toBeCloseTo(0.2890625, 9);
});
