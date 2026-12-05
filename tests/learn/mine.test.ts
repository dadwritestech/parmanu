import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mine, readLedgers } from '../../src/learn/mine';
import { repoWithRuns } from '../helpers/runs';

const bash = (cmd: string, output: string) => ({ t: 'tool_call', name: 'bash', args: { cmd }, ok: true, output });

/** One session's worth of records, with something of every kind. */
const session = (n: number) => [
  { t: 'run_start', task: `task ${n}` },
  bash('python -m pytest -q', 'exit code 127\n/usr/bin/python: No module named pytest'),
  bash('uv run pytest -q', 'exit code 0\n3 passed'),
  { t: 'check', cmd: 'uv run pytest -q', code: 0 },
  { t: 'libindex_hint', lang: 'python', container: 'requests', name: 'fetch', found: false, suggestions: ['get', 'post'] },
  { t: 'destructive', cmd: 'git push --force', approved: false },
  { t: 'ask', kind: 'ambiguous', summary: 'Which config file?', tried: [], options: [], default: '' },
  { t: 'answer', kind: 'ambiguous', text: 'use pyproject.toml', auto: false },
];

describe('mine', () => {
  test('a lesson seen in two runs is kept, with a source per run; one run teaches nothing', () => {
    expect(mine(repoWithRuns({ r1: session(1) }))).toEqual([]);
    const lessons = mine(repoWithRuns({ r1: session(1), r2: session(2) }));
    expect(lessons.map((l) => l.key)).toEqual([
      'fix:python -m',
      'check:uv run pytest -q',
      'library:python:requests.fetch',
      'refused:git push --force',
      'answer:ambiguous:Which config file?',
    ]);
    expect(lessons.map((l) => l.text)).toEqual([
      '`python -m` fails here (/usr/bin/python: No module named pytest); `uv run` works.',
      'Check changes with `uv run pytest -q`.',
      '`requests.fetch` does not exist in the installed python libraries; nearby: get, post.',
      'Do not run `git push --force`; the user refused it.',
      'Asked "Which config file?": the answer was "use pyproject.toml".',
    ]);
    expect(lessons[1]!.sources).toEqual([
      { run: 'r1', line: 4, quote: 'check `uv run pytest -q` exit 0' },
      { run: 'r2', line: 4, quote: 'check `uv run pytest -q` exit 0' },
    ]);
  });

  test('not lessons: auto answers, approved commands, failures that are not the environment, a failing next call', () => {
    const quiet = [
      bash('make', 'exit code 2\nerror: expected ;'),
      bash('make again', 'exit code 0\n'),
      bash('npm test', 'exit code 127\nsh: jest: command not found'),
      bash('npx jest', 'exit code 1\n1 failed'),
      { t: 'destructive', cmd: 'rm -rf build', approved: true },
      { t: 'ask', kind: 'stuck', summary: 'Go on?', tried: [], options: [], default: '' },
      { t: 'answer', kind: 'stuck', text: 'yes', auto: true },
      { t: 'check', cmd: 'npm test', code: 1 },
    ];
    expect(mine(repoWithRuns({ a: quiet, b: quiet }))).toEqual([]);
  });

  test('a torn line is skipped; runs are read oldest first', () => {
    const root = repoWithRuns({ b: [{ t: 'end' }], a: [{ t: 'end' }] });
    writeFileSync(join(root, '.anu', 'runs', 'a', 'ledger.jsonl'), '{"t":"end","ts":1}\n{"t":"ch');
    expect(readLedgers(root).map((r) => r.map((x) => `${x.run}:${x.line}`))).toEqual([['a:1'], ['b:1']]);
    expect(readLedgers(mkdtempSync(join(tmpdir(), 'parmanu-learn-')))).toEqual([]);
  });

  test('a check run as `cd <root> && X` is the same lesson as `X`', () => {
    const root = repoWithRuns({ a: [{ t: 'check', cmd: 'bun test', code: 0 }], b: [] });
    const cd = (p: string) => ({ t: 'check', cmd: `cd ${p} && bun test`, code: 0 });
    writeFileSync(join(root, '.anu', 'runs', 'b', 'ledger.jsonl'), JSON.stringify(cd(`"${root.toUpperCase()}/"`)) + '\n');
    expect(mine(root).map((l) => l.key)).toEqual(['check:bun test']);
    const other = repoWithRuns({ a: [cd('/elsewhere')], b: [cd('/elsewhere')] });
    expect(mine(other).map((l) => l.key)).toEqual(['check:cd /elsewhere && bun test']);
  });

  test('one failing command is one fix lesson; the newest working alternative wins', () => {
    const fail = bash('python -m pytest', 'exit code 127\n/usr/bin/python: No module named pytest');
    const lessons = mine(repoWithRuns({
      a: [fail, bash('uv run pytest', 'exit code 0\nok')],
      b: [fail, bash('poetry run pytest', 'exit code 0\nok')],
    }));
    expect(lessons.map((l) => [l.key, l.text])).toEqual([
      ['fix:python -m', '`python -m` fails here (/usr/bin/python: No module named pytest); `poetry run` works.'],
    ]);
  });
});
