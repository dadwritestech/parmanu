import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadlessAsker } from '../../src/ask/asker';
import { runLoose } from '../../src/foreman/loose';
import { Ledger } from '../../src/ledger/ledger';
import { profileFor } from '../../src/llm/profiles';
import { call, FakeLLM, type Turn } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

async function run(script: Turn[]) {
  const root = makeRepo(fixtureFiles('js-add'));
  const llm = new FakeLLM(script);
  const ledger = new Ledger(join(root, '.anu', 'runs', 'test', 'ledger.jsonl'));
  const r = await runLoose(
    { root, llm, profile: profileFor('fake'), asker: new HeadlessAsker(), ledger, wallMs: 600_000, includeGlobal: false, home: mkdtempSync(join(tmpdir(), 'h-')) },
    'Fix the add function in math.js',
  );
  return { r, llm, ledger };
}

const FIX = call('edit', { path: 'math.js', old: 'return a - b;', new: 'return a + b;' });
const DONE = call('done', { summary: 'fixed add', files_changed: ['math.js'], tests_passed: true });

test('one loop, then final verify', async () => {
  const { r, llm } = await run([FIX, DONE]);
  expect(r).toMatchObject({ status: 'done', verified: true, falseClaims: 0 });
  expect(llm.remaining).toBe(0);
  expect(llm.requests[0].messages[0].content).toContain('# Phase: loose');
}, 60_000);

test('a false claim gets one more loop with the failure', async () => {
  const { r, llm } = await run([DONE, FIX, DONE]);
  expect(r).toMatchObject({ status: 'done', verified: true, falseClaims: 1 });
  expect(llm.requests[1].messages[1].content).toContain('claim_match');
}, 60_000);

test('a misindented edit is sent back and fixed before the run is verified', async () => {
  // The exact edit a 9B model made live: the fix is right, but the closing brace moved.
  const BAD = call('edit', { path: 'math.js', old: '  return a - b;\n}', new: '    return a + b;\n  }' });
  const MEND = call('edit', { path: 'math.js', old: '    return a + b;\n  }', new: '  return a + b;\n}' });
  const { r, llm, ledger } = await run([BAD, DONE, MEND, DONE]);
  expect(r).toMatchObject({ status: 'done', verified: true });
  expect(llm.requests[2].messages[1].content).toContain('whitespace_intact');
  expect(ledger.ofType('gate').some((g) => g.gate === 'whitespace_intact' && g.pass === false)).toBe(true);
}, 60_000);
