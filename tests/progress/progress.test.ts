import { expect, test } from 'bun:test';
import { formatProgress } from '../../src/progress';

const rec = (t: string, o: Record<string, unknown>) => ({ t, ts: 0, ...o }) as never;

test('foreman plans print as numbered items', () => {
  expect(formatProgress(rec('plan', { items: [{ id: 1, text: 'read' }, { id: 2, text: 'fix' }] }))).toBe('  1. read\n  2. fix');
});

test('the agent plan tool prints its checklist, not "undefined. undefined"', () => {
  const out = formatProgress(rec('plan', { items: [{ step: 'write skeleton', done: true }, { step: 'add columns', done: false }] }))!;
  expect(out).not.toContain('undefined');
  expect(out).toBe('  ✓ write skeleton\n  · add columns');
});

test('a cut-off reply and a transient retry are shown', () => {
  expect(formatProgress(rec('output_cut', { cap: 6553, next: 12000 }))).toContain('6553');
  expect(formatProgress(rec('transient_retry', { n: 1, waitMs: 5000, error: 'HTTP 500' }))).toContain('HTTP 500');
});
