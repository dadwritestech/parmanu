import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { approve, learn, learnNew, pending, readState, reject } from '../../src/learn/candidates';
import { repoWithRuns } from '../helpers/runs';

const runs = (cmd: string) => ({
  r1: [{ t: 'check', cmd, code: 0 }, { t: 'destructive', cmd: 'git clean -fdx', approved: false }],
  r2: [{ t: 'check', cmd, code: 0 }, { t: 'destructive', cmd: 'git clean -fdx', approved: false }],
});

describe('learned skills', () => {
  test('learn writes one candidate per kind, citing the ledger lines', () => {
    const root = repoWithRuns(runs('bun test'));
    expect(learn(root).map((c) => [c.name, c.fresh])).toEqual([
      ['learned-checks', 1],
      ['learned-refused-commands', 1],
    ]);
    expect(readFileSync(join(root, '.anu', 'learned', 'learned-checks', 'SKILL.md'), 'utf8')).toBe(
      [
        '---',
        'name: learned-checks',
        'description: How to check changes in this project, learned from past sessions',
        '---',
        '',
        'These commands checked changes in this project in past sessions:',
        '',
        '- Check changes with `bun test`.',
        '',
        '## Sources',
        '',
        '- r1 ledger.jsonl:1: check `bun test` exit 0',
        '- r2 ledger.jsonl:1: check `bun test` exit 0',
        '',
      ].join('\n'),
    );
    expect(pending(root).map((p) => p.name)).toEqual(['learned-checks', 'learned-refused-commands']);
    expect(pending(root)[0]!.description).toBe('How to check changes in this project, learned from past sessions');
  });

  test('approve moves it to .anu/skills; reject drops it; neither comes back until a new lesson appears', () => {
    const root = repoWithRuns(runs('bun test'));
    learn(root);
    const path = approve(root, 'learned-checks');
    expect(path).toBe(join(root, '.anu', 'skills', 'learned-checks', 'SKILL.md'));
    expect(readFileSync(path, 'utf8')).toContain('- Check changes with `bun test`.');
    reject(root, 'learned-refused-commands');
    expect(readState(root)).toEqual({ approved: ['check:bun test'], rejected: ['refused:git clean -fdx'] });
    expect(learn(root)).toEqual([]);
    expect(pending(root)).toEqual([]);
    expect(() => approve(root, 'learned-checks')).toThrow('No learned skill "learned-checks"');

    // A new check command: the candidate has both, one of them fresh; the rejected lesson stays out.
    for (const id of ['r3', 'r4']) {
      mkdirSync(join(root, '.anu', 'runs', id), { recursive: true });
      writeFileSync(join(root, '.anu', 'runs', id, 'ledger.jsonl'), '{"t":"check","cmd":"bun run typecheck","code":0,"ts":1}\n');
    }
    const c = learn(root);
    expect(c.map((x) => [x.name, x.fresh, x.lessons.length])).toEqual([['learned-checks', 1, 2]]);
    approve(root, 'learned-checks');
    expect(readFileSync(path, 'utf8')).toContain('- Check changes with `bun run typecheck`.');
    expect(existsSync(join(repoWithRuns({}), '.anu', 'learned'))).toBe(false);
  });

  test('old candidates go when their lessons are gone', () => {
    const root = repoWithRuns(runs('bun test'));
    learn(root);
    reject(root, 'learned-checks');
    expect(learn(root).map((c) => c.name)).toEqual(['learned-refused-commands']);
    expect(pending(root).map((p) => p.name)).toEqual(['learned-refused-commands']);
  });
});

describe('learnNew', () => {
  test('counts lessons that were not waiting already', () => {
    const root = repoWithRuns(runs('bun test'));
    expect(learnNew(root)).toBe(2);
    expect(learnNew(root)).toBe(0);
    reject(root, 'learned-refused-commands');
    expect(learnNew(root)).toBe(0);
  });
});
