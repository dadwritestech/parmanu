import { describe, expect, test } from 'bun:test';
import { Loops, type Progress, Repeats, stallNote } from '../../src/agent/guards';

const p = (o: Partial<Progress>): Progress => ({ turn: 1, checkTurn: null, fixTurn: null, green: false, sent: [], ...o });

describe('stall guards', () => {
  test('no check: a nudge at turn 8, a harder one at 14, each once', () => {
    const s = p({});
    const at = (turn: number) => stallNote(Object.assign(s, { turn }));
    expect(at(7)).toBeNull();
    expect(at(8)).toContain('without a check');
    expect(at(9)).toBeNull();
    expect(at(14)).toContain('still no check');
    expect(at(15)).toBeNull();
  });

  test('still no check after that: the hard nudge repeats every 10 turns (M2, django-11149 explored for 50 turns)', () => {
    const s = p({});
    const fired = Array.from({ length: 45 }, (_, i) => i + 1).filter((turn) => stallNote(Object.assign(s, { turn })));
    expect(fired).toEqual([8, 14, 24, 34, 44]);
  });

  test('a failing check with no source edit for 8 turns asks for the fix; 20 turns without green asks to step back', () => {
    const s = p({ checkTurn: 5 });
    expect(stallNote(Object.assign(s, { turn: 12 }))).toBeNull();
    expect(stallNote(Object.assign(s, { turn: 13 }))).toContain('not changed the source');
    expect(stallNote(Object.assign(s, { turn: 25, fixTurn: 20 }))).toContain('Step back');
  });

  test('an edit after the check, or a passing check, silences the guards', () => {
    expect(stallNote(p({ turn: 13, checkTurn: 5, fixTurn: 6 }))).toBeNull();
    expect(stallNote(p({ turn: 40, checkTurn: 5, green: true }))).toBeNull();
  });

  test('the same probe against the same code is flagged from its third run; after an edit it starts over', () => {
    const r = new Repeats();
    const probe = "python - <<'EOF'\nfrom x import y\nprint(y)\nEOF";
    expect(r.note(probe, 'd0')).toBeNull();
    expect(r.note(probe.replace('\n', '\n  '), 'd0')).toBeNull();
    expect(r.note(probe, 'd0')).toContain('3 times');
    expect(r.note(probe, 'd1')).toBeNull();
  });

  test('the fifth identical run against the same code is refused with the last output, until the code changes', () => {
    const r = new Repeats();
    const cmd = 'cargo test';
    for (let i = 0; i < 4; i++) {
      expect(r.refuse(cmd, 'd0')).toBeNull();
      r.note(cmd, 'd0', `out ${i}`);
    }
    const no = r.refuse(cmd, 'd0');
    expect(no).toContain('did not run');
    expect(no).toContain('out 3');
    expect(r.refuse(cmd, 'd1')).toBeNull();
  });
});

test('loop temperature rises above the usual one, and the server default counts as 1.0', () => {
  const l = new Loops();
  const call = [{ name: 'edit', args: { path: 'a' } }];
  expect(l.temperature()).toBeUndefined();
  l.repeat(call, 'd', 'd');
  l.repeat(call, 'd', 'd');
  expect([l.temperature(0.2), l.temperature()]).toEqual([0.8, 1.1]);
  l.repeat(call, 'd', 'd');
  expect([l.temperature(0.2), l.temperature()]).toEqual([1, 1.2]);
  l.repeat([{ name: 'read', args: { path: 'a' } }], 'd', 'd');
  expect(l.temperature()).toBeUndefined();
});
