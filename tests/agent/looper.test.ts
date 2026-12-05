import { describe, expect, test } from 'bun:test';
import { clipNote, codeView, LOOP, LOOP_REQUEST, Looper, loopFromEnv, passMessage } from '../../src/agent/looper';

const turn = (o: Partial<{ tokens: number; checkFailedThisTurn: boolean; lastEditFailed: boolean; green: boolean }> = {}) => ({
  tokens: 0,
  checkFailedThisTurn: true,
  lastEditFailed: false,
  green: false,
  ...o,
});

describe('looper', () => {
  test('a pass ends after N failed checks, only on a turn whose check failed', () => {
    const l = new Looper({ checks: 2, tokens: 1e9 });
    l.onCheck(true);
    expect(l.due(turn())).toBe(false);
    l.onCheck(false);
    expect(l.due(turn())).toBe(false);
    l.onCheck(true);
    expect(l.due(turn())).toBe(true);
    expect(l.due(turn({ checkFailedThisTurn: false }))).toBe(false);
    expect(l.due(turn({ lastEditFailed: true }))).toBe(false);
    expect(l.due(turn({ green: true }))).toBe(false);
  });

  test('a pass ends on token growth since it began, and begin resets the count', () => {
    const l = new Looper({ checks: 99, tokens: 1000 });
    l.begin(5000);
    expect(l.pass).toBe(2);
    expect(l.due(turn({ tokens: 5900 }))).toBe(false);
    expect(l.due(turn({ tokens: 6000 }))).toBe(true);
    const k = new Looper({ checks: 1, tokens: 1e9 });
    k.onCheck(true);
    k.begin(0);
    expect(k.due(turn())).toBe(false);
  });

  test('restore only after consecutive worse pass ends', () => {
    const l = new Looper({ checks: 2, tokens: 1 });
    expect(l.restoreDue(true)).toBe(false);
    expect(l.restoreDue(false)).toBe(false);
    expect(l.restoreDue(true)).toBe(false);
    expect(l.restoreDue(true)).toBe(true);
    expect(l.restoreDue(true)).toBe(false);
  });

  test('a diff seen at an earlier pass end is a fixed point', () => {
    const l = new Looper({ checks: 2, tokens: 1 });
    expect(l.fixedPoint('a')).toBe(false);
    expect(l.fixedPoint('b')).toBe(false);
    expect(l.fixedPoint('a')).toBe(true);
  });

  test('env: ANU_LOOP=0 turns it off; the others override', () => {
    expect(loopFromEnv({ ANU_LOOP: '0' })).toBeNull();
    expect(loopFromEnv({})).toEqual({ checks: LOOP.checks, tokens: LOOP.tokens });
    expect(loopFromEnv({ ANU_LOOP_CHECKS: '3', ANU_LOOP_TOKENS: '9000' })).toEqual({ checks: 3, tokens: 9000 });
    expect(loopFromEnv({ ANU_LOOP_CHECKS: 'x' })?.checks).toBe(LOOP.checks);
  });

  test('pass message holds the note, code, check tail, facts; escalation and restore only when set', () => {
    const v = { pass: 3, minutesLeft: 4, note: '## Ruled out\n- X', code: 'CODE', check: 'make test', checkTail: 'FAIL: y', facts: 'FACTS', escalate: false, restored: false };
    const plain = passMessage(v);
    for (const s of ['# Pass 3', 'About 4 min left', '- X', 'CODE', '`make test`', 'FAIL: y', 'FACTS']) expect(plain).toContain(s);
    expect(plain.trimEnd().endsWith('Start by quoting the failing line you will fix, then edit.')).toBe(true);
    expect(plain).not.toContain('different approach');
    expect(plain).not.toContain('put back');
    const hot = passMessage({ ...v, escalate: true, restored: true });
    expect(hot).toContain('Take a different approach from everything under Ruled out');
    expect(hot).toContain('put back the closest version');
    expect(passMessage({ ...v, note: '' })).toContain('(none yet)');
  });

  test('note request carries the previous note; clipNote keeps the top', () => {
    expect(LOOP_REQUEST('')).not.toContain('previous loop note');
    expect(LOOP_REQUEST('OLD')).toContain('The previous loop note:\nOLD');
    for (const h of ['## Evidence', '## Cause', '## Ruled out', '## Next']) expect(LOOP_REQUEST('')).toContain(h);
    const long = `## Evidence\n${'x'.repeat(5000)}`;
    expect(clipNote(long).startsWith('## Evidence')).toBe(true);
    expect(clipNote(long).length).toBeLessThan(LOOP.noteChars + 10);
  });

  test('code view: full files when small, the diff when large, a line when nothing changed', () => {
    expect(codeView([], '')).toContain('No files changed');
    const small = codeView([{ path: 'a.js', content: 'let a = 1;' }, { path: 'b.js', content: null }], 'DIFF');
    expect(small).toContain('### a.js');
    expect(small).toContain('let a = 1;');
    expect(small).toContain('(deleted)');
    const big = codeView([{ path: 'a.js', content: 'y'.repeat(100_000) }], 'THE DIFF', 100);
    expect(big).toContain('THE DIFF');
    expect(big).not.toContain('yyyy');
  });
});
