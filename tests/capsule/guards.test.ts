import { expect, test } from 'bun:test';
import { StallDetector } from '../../src/capsule/guards';

const c = (name: string, args = {}) => ({ id: 'x', name, args });

test('three identical calls with identical output is a stall', () => {
  const s = new StallDetector();
  expect(s.record(c('read', { path: 'a' }), 'same', false)).toBeNull();
  expect(s.record(c('read', { path: 'a' }), 'same', false)).toBeNull();
  expect(s.record(c('read', { path: 'a' }), 'same', false)).toContain('3 times');
});

test('a successful edit resets the detector', () => {
  const s = new StallDetector();
  s.record(c('read'), 'o', false);
  s.record(c('read'), 'o', false);
  s.record(c('edit'), 'edited', true);
  expect(s.record(c('read'), 'o', false)).toBeNull();
});

test('three replies without a tool call is a stall', () => {
  const s = new StallDetector();
  expect(s.record(null, 'thinking a', false)).toBeNull();
  expect(s.record(null, 'thinking b', false)).toBeNull();
  expect(s.record(null, 'thinking c', false)).toContain('without a tool call');
});
