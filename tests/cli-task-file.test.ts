import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, type CliIO } from '../src/cli';
import { call, FakeLLM, type Turn } from './helpers/fake-llm';
import { fixtureFiles, makeRepo } from './helpers/repo';

function io(cwd: string, script: Turn[] = []): CliIO & { outs: string[]; errs: string[] } {
  const outs: string[] = [];
  const errs: string[] = [];
  return {
    outs,
    errs,
    out: (s) => outs.push(s),
    err: (s) => errs.push(s),
    env: { ANU_MODEL: 'fake-model' },
    cwd,
    isTTY: false,
    makeLLM: () => new FakeLLM(script),
  };
}

const FIX = call('edit', { path: 'math.js', old: 'return a - b;', new: 'return a + b;' });
const DONE = call('done', { summary: 'fixed add', files_changed: ['math.js'], tests_passed: true });

test('--task-file reads the task from a file outside the repo', async () => {
  const root = makeRepo(fixtureFiles('js-add'));
  const file = join(mkdtempSync(join(tmpdir(), 'parmanu-task-')), 'task.md');
  writeFileSync(file, 'Fix add in math.js\nIt subtracts.\n');
  const x = io(root, [FIX, DONE]);
  expect(await main(['run', '--loose', '--json', '--no-global', '--task-file', file], x)).toBe(0);
  const recs = x.outs.map((l) => JSON.parse(l));
  expect(recs[0]).toMatchObject({ t: 'run_start', task: 'Fix add in math.js\nIt subtracts.' });
}, 60_000);

test('--task-file that does not exist exits 1', async () => {
  const x = io('.');
  expect(await main(['run', '--task-file', join(tmpdir(), 'nope-parmanu-task.md')], x)).toBe(1);
  expect(x.errs.join('\n')).toContain('no such task file');
});
