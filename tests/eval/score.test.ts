import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listExercises } from '../../src/eval/exercise';
import { prepareExercise } from '../../src/eval/prepare';
import { type Exec, scoreExercise, tail } from '../../src/eval/score';
import { makeBench } from '../helpers/bench';

function setup() {
  const ex = listExercises(makeBench()).find((e) => e.id === 'python/two-fer')!;
  const tmp = mkdtempSync(join(tmpdir(), 'parmanu-score-'));
  const work = join(tmp, 'work');
  prepareExercise(ex, work, 'img:1');
  return { ex, tmp, work };
}

test('scores the solution files against pristine tests', async () => {
  const { ex, tmp, work } = setup();
  writeFileSync(join(work, 'two_fer.py'), 'SOLVED\n');
  writeFileSync(join(work, 'two_fer_test.py'), 'def test_cheat():\n    pass\n');
  const seen: { argv: string[]; cwd: string; test: string; solution: string }[] = [];
  const exec: Exec = async (argv, o) => {
    seen.push({
      argv,
      cwd: o.cwd,
      test: readFileSync(join(o.cwd, 'two_fer_test.py'), 'utf8'),
      solution: readFileSync(join(o.cwd, 'two_fer.py'), 'utf8'),
    });
    return { code: 0, timedOut: false, stdout: '1 passed\n', stderr: '', ms: 5 };
  };
  const s = await scoreExercise(ex, work, join(tmp, 'score'), { image: 'img:1', exec });
  expect(s).toEqual({ passed: true, testExit: 0, testTimedOut: false, testTail: '1 passed' });
  expect(seen[0].solution).toBe('SOLVED\n');
  expect(seen[0].test).toContain('One for Alice');
  expect(seen[0].argv.slice(0, 3)).toEqual(['docker', 'run', '--rm']);
  expect(seen[0].argv.at(-1)).toBe('python');
  expect(seen[0].cwd).toBe(join(tmp, 'score'));
});

test('a timeout or a non-zero exit is a fail', async () => {
  const { ex, tmp, work } = setup();
  const timedOut: Exec = async () => ({ code: null, timedOut: true, stdout: '', stderr: 'slow', ms: 9 });
  expect(await scoreExercise(ex, work, join(tmp, 's1'), { exec: timedOut })).toMatchObject({ passed: false, testTimedOut: true, testExit: null });
  const failed: Exec = async () => ({ code: 1, timedOut: false, stdout: '1 failed', stderr: '', ms: 9 });
  expect(await scoreExercise(ex, work, join(tmp, 's2'), { exec: failed })).toMatchObject({ passed: false, testExit: 1 });
});

test('tail keeps the last lines', () => {
  expect(tail(Array.from({ length: 50 }, (_, i) => `l${i}`).join('\r\n'), 3)).toBe('l47\nl48\nl49');
});
