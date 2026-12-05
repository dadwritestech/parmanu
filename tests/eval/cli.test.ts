import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CliIO, main } from '../../src/cli';
import { evalMain } from '../../src/eval/cli';
import type { PolyglotDeps } from '../../src/eval/run';
import { makeBench } from '../helpers/bench';

function io(cwd: string): CliIO & { outs: string[]; errs: string[] } {
  const outs: string[] = [];
  const errs: string[] = [];
  return { outs, errs, out: (s) => outs.push(s), err: (s) => errs.push(s), env: {}, cwd, isTTY: false };
}

const deps: PolyglotDeps = {
  runAgent: async () => ({ code: 0, timedOut: false, stdout: '', stderr: '', ms: 1000 }),
  score: async () => ({ passed: true, testExit: 0, testTimedOut: false, testTail: '' }),
  parmanuCommit: () => 'abc',
  benchCommit: () => 'def',
};

test('eval polyglot checks its options', async () => {
  const bench = makeBench();
  const bad = io('.');
  expect(await evalMain(['polyglot', '--bench', bench, '--config', 'cursor', '--model', 'm'], bad, deps)).toBe(1);
  expect(bad.errs.join('\n')).toContain('--config must be one of');
  const noBench = io('.');
  expect(await evalMain(['polyglot', '--config', 'parmanu', '--model', 'm'], noBench, deps)).toBe(1);
  expect(noBench.errs.join('\n')).toContain('--bench');
  const noModel = io('.');
  expect(await evalMain(['polyglot', '--bench', bench, '--config', 'parmanu'], noModel, deps)).toBe(1);
  expect(noModel.errs.join('\n')).toContain('ANU_MODEL');
});

test('eval polyglot runs, then eval report prints the table', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'parmanu-evalcli-'));
  const x = io(tmp);
  expect(await evalMain(['polyglot', '--bench', makeBench(), '--config', 'parmanu', '--model', 'm', '--only', 'python', '--results', 'r.jsonl'], x, deps)).toBe(0);
  expect(x.outs.at(-1)).toContain('parmanu m: 1/1 solved this run');
  const y = io(tmp);
  expect(await evalMain(['report', '--results', 'r.jsonl'], y)).toBe(0);
  expect(y.outs.join('\n')).toContain('| parmanu | dev | 1 | 1 | 100.0% (');
});

test('anu eval is routed from the main CLI', async () => {
  const x = io('.');
  expect(await main(['eval', 'frobnicate'], x)).toBe(1);
  expect(x.errs.join('\n')).toContain('unknown eval command');
});
