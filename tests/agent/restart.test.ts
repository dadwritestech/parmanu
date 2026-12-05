import { describe, expect, test } from 'bun:test';
import { RESTART, Restarter, restartFromEnv, restartMessage } from '../../src/agent/restart';

const turn = (o: Partial<{ tokens: number; minutesLeft: number; green: boolean; lastEditFailed: boolean; thrash: boolean }> = {}) => ({
  tokens: 1e6,
  minutesLeft: 9,
  green: false,
  lastEditFailed: false,
  thrash: false,
  ...o,
});

describe('restarter', () => {
  test('due after N failed checks that do not beat the best score; a gain or a pass resets the count', () => {
    const r = new Restarter({ stallChecks: 2, minTokens: 0, max: 5 });
    r.onCheck(true, 1); // first score is the best
    r.onCheck(true, 0);
    expect(r.due(turn())).toBe(false);
    r.onCheck(true, 2); // a gain
    r.onCheck(true, 2);
    expect(r.due(turn())).toBe(false);
    r.onCheck(true, 1);
    expect(r.due(turn())).toBe(true);
    r.onCheck(false, 3);
    expect(r.due(turn())).toBe(false);
  });

  test('the thrash guard is a stall too; green, a failed edit, few tokens, little time or max reached block it', () => {
    const r = new Restarter({ stallChecks: 99, minTokens: 1000, max: 1 });
    expect(r.due(turn({ thrash: true }))).toBe(true);
    expect(r.due(turn({ thrash: true, green: true }))).toBe(false);
    expect(r.due(turn({ thrash: true, lastEditFailed: true }))).toBe(false);
    expect(r.due(turn({ thrash: true, tokens: 999 }))).toBe(false);
    expect(r.due(turn({ thrash: true, minutesLeft: RESTART.minMinutes - 0.5 }))).toBe(false);
    r.begin();
    expect(r.count).toBe(1);
    expect(r.due(turn({ thrash: true }))).toBe(false);
  });

  test('env: off unless ANU_RESTART=1; the others override', () => {
    expect(restartFromEnv({})).toBeNull();
    expect(restartFromEnv({ ANU_RESTART: '1' })).toEqual({ stallChecks: RESTART.stallChecks, minTokens: RESTART.minTokens, max: RESTART.max });
    expect(restartFromEnv({ ANU_RESTART: '1', ANU_RESTART_CHECKS: '5', ANU_RESTART_MAX: 'x' })).toMatchObject({ stallChecks: 5, max: RESTART.max });
  });

  test('message: the attempt section only when there is a diff; a long diff is clipped', () => {
    const v = { n: 1, minutesLeft: 5, code: 'CODE', check: 'make test', checkTail: 'FAIL: y', attempt: '', attemptDir: '.anu/attempt-1', restored: true, facts: 'FACTS' };
    const plain = restartMessage(v);
    for (const s of ['# Fresh start 1', 'About 5 min left', 'came closest', 'CODE', '`make test`', 'FAIL: y', 'FACTS']) expect(plain).toContain(s);
    expect(plain).not.toContain('stalled attempt (optional)');
    expect(restartMessage({ ...v, restored: false })).toContain('the code as it is now');
    const big = restartMessage({ ...v, attempt: `+x\n${'y'.repeat(20_000)}` });
    expect(big).toContain('.anu/attempt-1/');
    expect(big).toContain('[... the rest is in the saved files]');
    expect(big.length).toBeLessThan(RESTART.patchChars + 2000);
  });
});
