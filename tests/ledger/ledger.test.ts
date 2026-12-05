import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ledger, newRunId } from '../../src/ledger/ledger';

const tmpLedger = () => join(mkdtempSync(join(tmpdir(), 'parmanu-l-')), 'runs', 'r1', 'ledger.jsonl');

test('append writes one JSON line per record', () => {
  const p = tmpLedger();
  const l = new Ledger(p);
  l.append('task', { task: 'x' });
  l.append('plan', { items: [] });
  const lines = readFileSync(p, 'utf8').trim().split('\n');
  expect(lines.length).toBe(2);
  expect(JSON.parse(lines[0]).t).toBe('task');
  expect(typeof JSON.parse(lines[0]).ts).toBe('number');
});

test('reloading reads existing records back', () => {
  const p = tmpLedger();
  new Ledger(p).append('task', { task: 'x' });
  const again = new Ledger(p);
  expect(again.all().length).toBe(1);
  expect(again.ofType('task')[0].task).toBe('x');
});

test('listeners see every append', () => {
  const l = new Ledger(tmpLedger());
  const seen: string[] = [];
  l.onAppend((r) => seen.push(r.t));
  l.append('a');
  l.append('b');
  expect(seen).toEqual(['a', 'b']);
});

test('newRunId is sortable and unique-ish', () => {
  const id = newRunId(new Date('2026-11-12T10:20:30Z'));
  expect(id).toMatch(/^20261112T102030-[a-z0-9]{4}$/);
});
