import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atCheckpoint, restoreCheckpoint, takeCheckpoint } from '../../src/agent/checkpoint';
import { snapshotBaseline } from '../../src/git/git';
import { execPrefix, runShell, shellArgv } from '../../src/tools/shell';
import { makeRepo } from '../helpers/repo';

describe('checkpoint', () => {
  test('restores edited, new and deleted files, and removes files added after it', () => {
    const root = makeRepo({ 'a.txt': 'a0\n', 'b.txt': 'b0\n' });
    const base = snapshotBaseline(root);
    writeFileSync(join(root, 'a.txt'), 'a1\n');
    writeFileSync(join(root, 'new.txt'), 'n1\n');
    const cp = takeCheckpoint(root, base);
    expect(atCheckpoint(root, base, cp)).toBe(true);

    writeFileSync(join(root, 'a.txt'), 'a2\n');
    writeFileSync(join(root, 'b.txt'), 'b2\n');
    writeFileSync(join(root, 'later.txt'), 'x\n');
    expect(atCheckpoint(root, base, cp)).toBe(false);

    restoreCheckpoint(root, base, cp);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a1\n');
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('b0\n');
    expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('n1\n');
    expect(existsSync(join(root, 'later.txt'))).toBe(false);
    expect(atCheckpoint(root, base, cp)).toBe(true);
  });
});

describe('ANU_EXEC', () => {
  test('prefixes every shell command, so tools can run inside a container', () => {
    const env = { ANU_EXEC: 'docker exec -w /testbed box' };
    expect(execPrefix(env)).toEqual(['docker', 'exec', '-w', '/testbed', 'box']);
    expect(shellArgv('pytest -q', env)).toEqual(['docker', 'exec', '-w', '/testbed', 'box', 'bash', '-c', 'pytest -q']);
  });

  test('a timeout kills the command behind the prefix too, not only the prefix process (M2, sympy-13878)', async () => {
    // Killing `docker exec` leaves the command running in the container; `env` stands in for it here.
    const root = makeRepo({ 'a.txt': 'a' });
    const saved = process.env.ANU_EXEC;
    process.env.ANU_EXEC = 'env';
    try {
      const r = await runShell('sleep 3; echo late > late.txt', root, 1000);
      expect(r.timedOut).toBe(true);
      await Bun.sleep(3500);
      expect(existsSync(join(root, 'late.txt'))).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.ANU_EXEC;
      else process.env.ANU_EXEC = saved;
    }
  }, 10_000);

  test('without it, commands run on the host shell', () => {
    expect(execPrefix({})).toEqual([]);
    expect(shellArgv('ls', { ANU_SHELL: '/bin/zsh' })).toEqual(['/bin/zsh', '-c', 'ls']);
  });
});
