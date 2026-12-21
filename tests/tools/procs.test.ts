import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { killAll, killStrays, livePids, msysDescendants, parseMsysPs, strayGroups } from '../../src/tools/procs';
import { runShell } from '../../src/tools/shell';

describe('procs', () => {
  test('killAll ends a running shell and its children fast', async () => {
    const t0 = Date.now();
    const run = runShell('sleep 30 & sleep 30; wait', tmpdir(), 60_000);
    await Bun.sleep(700);
    expect(livePids().length).toBeGreaterThanOrEqual(1);
    expect(killAll()).toBeGreaterThanOrEqual(1);
    const r = await run;
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(r.code).not.toBe(0);
    expect(livePids()).toEqual([]);
  }, 20_000);

  test('a finished shell is no longer tracked', async () => {
    await runShell('true', tmpdir(), 10_000);
    await Bun.sleep(50);
    expect(livePids()).toEqual([]);
  });
});

/** Processes still alive in the given msys process groups. */
const inGroups = (groups: number[]) =>
  parseMsysPs(spawnSync('bash', ['-c', 'ps'], { encoding: 'utf8' }).stdout ?? '').filter((r) => groups.includes(r.pgid)).length;

describe.if(process.platform === 'win32')('strays (a server the model left running with &)', () => {
  test('killStrays ends a child the shell left behind after it exited', async () => {
    const r = await runShell('sleep 30 >/dev/null 2>&1 & echo started', tmpdir(), 10_000);
    expect(r.output).toContain('started');
    const groups = strayGroups();
    expect(groups.length).toBeGreaterThan(0);
    expect(inGroups(groups)).toBeGreaterThan(0);
    expect(killStrays()).toBeGreaterThan(0);
    expect(inGroups(groups)).toBe(0);
    expect(strayGroups()).toEqual([]);
  }, 20_000);

  test('a timed-out command is killed with its children, not just the shell', async () => {
    const r = await runShell('sleep 30 & sleep 30', tmpdir(), 1_500);
    expect(r.timedOut).toBe(true);
    const groups = strayGroups();
    expect(inGroups(groups)).toBe(0);
    killStrays();
  }, 20_000);
});

describe('msys process table', () => {
  const PS = [
    '      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND',
    '   194051       1  194051      40984  ?         197609 11:25:04 /usr/bin/bash',
    '   194052  194051  194051      27148  ?         197609 11:25:04 /usr/bin/sleep',
    '   194060       1  194051      12452  ?         197609 11:25:04 /usr/bin/sleep',
    'S  200000       1  200000      55555  pty0      197609 11:20:00 /usr/bin/bash',
  ].join('\n');
  test('parses rows, with or without a status letter', () => {
    expect(parseMsysPs(PS).map((r) => r.winpid)).toEqual([40984, 27148, 12452, 55555]);
  });
  test('finds children by parent and orphans by group, never unrelated shells', () => {
    expect(msysDescendants(40984, parseMsysPs(PS)).sort()).toEqual([12452, 27148]);
    expect(msysDescendants(99999, parseMsysPs(PS))).toEqual([]);
  });
});
