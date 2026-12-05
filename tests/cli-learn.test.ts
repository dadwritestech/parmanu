import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type CliIO, learnNotice, main } from '../src/cli';
import { repoWithRuns } from './helpers/runs';

function io(cwd: string): CliIO & { outs: string[]; errs: string[] } {
  const outs: string[] = [];
  const errs: string[] = [];
  return { outs, errs, out: (s) => outs.push(s), err: (s) => errs.push(s), env: {}, cwd, isTTY: false };
}

const twice = { r1: [{ t: 'check', cmd: 'bun test', code: 0 }], r2: [{ t: 'check', cmd: 'bun test', code: 0 }] };

describe('anu learn', () => {
  test('lists the candidates, shows one, approves it; then nothing is new', async () => {
    const root = repoWithRuns(twice);
    const a = io(root);
    expect(await main(['learn'], a)).toBe(0);
    expect(a.outs[0]).toContain('1 learned skill to review in');
    expect(a.outs[0]).toContain('  learned-checks  How to check changes in this project, learned from past sessions (1 new, 1 in all)');
    expect(await main(['learn', 'show', 'learned-checks'], a)).toBe(0);
    expect(a.outs[1]).toContain('- r1 ledger.jsonl:1: check `bun test` exit 0');
    expect(await main(['learn', 'approve', 'learned-checks'], a)).toBe(0);
    expect(a.outs[2]).toStartWith('Approved learned-checks: ');
    expect(existsSync(join(root, '.anu', 'skills', 'learned-checks', 'SKILL.md'))).toBe(true);
    expect(await main(['learn'], a)).toBe(0);
    expect(a.outs[3]).toBe('Nothing new to learn: a lesson needs to show up in two sessions.');
  });

  test('reject, and the errors', async () => {
    const root = repoWithRuns(twice);
    const a = io(root);
    await main(['learn'], a);
    expect(await main(['learn', 'reject', 'learned-checks'], a)).toBe(0);
    expect(a.outs.at(-1)).toBe('Rejected learned-checks; its lessons are not proposed again.');
    expect(await main(['learn', 'approve'], a)).toBe(1);
    expect(a.errs.at(-1)).toBe('parmanu: Usage: anu learn approve <name>');
    expect(await main(['learn', 'show', 'nope'], a)).toBe(1);
    expect(a.errs.at(-1)).toBe('parmanu: No learned skill "nope". Run anu learn first.');
    expect(await main(['learn', 'what'], a)).toBe(1);
    expect(a.errs.at(-1)).toBe('parmanu: Usage: anu learn [show|approve|reject <name>]');
  });
});

describe('the after-chat notice', () => {
  test('says so once when there is something new; ANU_LEARN=0 is quiet', () => {
    const off = io(repoWithRuns(twice));
    learnNotice(off.cwd, { ...off, env: { ANU_LEARN: '0' } });
    expect(off.errs).toEqual([]);
    const a = io(repoWithRuns(twice));
    learnNotice(a.cwd, a);
    learnNotice(a.cwd, a);
    expect(a.errs).toEqual(['parmanu learned 1 new thing from your sessions; review with: anu learn']);
    learnNotice(io(repoWithRuns({})).cwd, a);
    expect(a.errs.length).toBe(1);
  });
});
