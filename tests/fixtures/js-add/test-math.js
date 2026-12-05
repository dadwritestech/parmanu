import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, mul } from './math.js';

test('adds', () => {
  assert.equal(add(2, 3), 5);
});

test('multiplies', () => {
  assert.equal(mul(2, 3), 6);
});