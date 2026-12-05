import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadlessAsker, TtyAsker, withLedger } from '../../src/ask/asker';
import { Ledger } from '../../src/ledger/ledger';
import type { AskTrigger } from '../../src/signals/types';

const T: AskTrigger = { kind: 'stall', summary: 'stuck on step 2', tried: ['edit a.py'], options: ['Replan', 'Stop here'], default: 'Replan' };

test('headless answers with the default and denies destructive commands', async () => {
  const a = new HeadlessAsker();
  const ans = await a.ask(T);
  expect(ans).toEqual({ text: expect.stringContaining('No human available. Proceed with: Replan'), choice: 'Replan', auto: true });
  expect(await a.approveDestructive('rm -rf x')).toBe(false);
});

test('tty: a number picks an option, empty picks the default, text is free-form', async () => {
  const replies = ['2', '', 'try the other file'];
  const prompts: string[] = [];
  const a = new TtyAsker(async (q) => {
    prompts.push(q);
    return replies.shift()!;
  });
  expect(await a.ask(T)).toEqual({ text: 'Stop here', choice: 'Stop here', auto: false });
  expect(await a.ask(T)).toEqual({ text: 'Replan', choice: 'Replan', auto: false });
  expect(await a.ask(T)).toEqual({ text: 'try the other file', auto: false });
  expect(prompts[0]).toContain('stuck on step 2');
  expect(prompts[0]).toContain('1) Replan  (default)');
});

test('tty destructive approval needs an explicit yes', async () => {
  expect(await new TtyAsker(async () => 'y').approveDestructive('rm -rf x')).toBe(true);
  expect(await new TtyAsker(async () => '').approveDestructive('rm -rf x')).toBe(false);
});

test('withLedger records ask and answer', async () => {
  const l = new Ledger(join(mkdtempSync(join(tmpdir(), 'parmanu-a-')), 'l.jsonl'));
  await withLedger(new HeadlessAsker(), l).ask(T);
  expect(l.all().map((r) => r.t)).toEqual(['ask', 'answer']);
  expect(l.ofType('answer')[0].auto).toBe(true);
});
