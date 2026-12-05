import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Exercise } from './exercise';
import { DEFAULT_IMAGE, prepareExercise } from './prepare';
import { type ProcResult, runProcess } from './proc';

export interface Score {
  passed: boolean;
  testExit: number | null;
  testTimedOut: boolean;
  testTail: string;
}

export type Exec = (argv: string[], opts: { cwd: string; timeoutMs: number }) => Promise<ProcResult>;

export interface ScoreOptions {
  image?: string;
  timeoutMs?: number;
  exec?: Exec;
}

export const tail = (s: string, n = 30) => s.replace(/\r\n/g, '\n').trimEnd().split('\n').slice(-n).join('\n');

/** Copies only the solution files from the agent's repo into a fresh exercise copy and runs its tests. */
export async function scoreExercise(ex: Exercise, workDir: string, scoreDir: string, opts: ScoreOptions = {}): Promise<Score> {
  const p = prepareExercise(ex, scoreDir, opts.image ?? DEFAULT_IMAGE);
  for (const f of ex.solution) {
    const from = join(workDir, f);
    if (!existsSync(from)) continue;
    mkdirSync(dirname(join(scoreDir, f)), { recursive: true });
    copyFileSync(from, join(scoreDir, f));
  }
  const exec: Exec = opts.exec ?? ((argv, o) => runProcess(argv, o));
  const r = await exec(p.verify.split(' '), { cwd: scoreDir, timeoutMs: opts.timeoutMs ?? 180_000 });
  return { passed: !r.timedOut && r.code === 0, testExit: r.code, testTimedOut: r.timedOut, testTail: tail(`${r.stdout}\n${r.stderr}`) };
}
