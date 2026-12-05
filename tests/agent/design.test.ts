import { describe, expect, test } from 'bun:test';
import { DESIGN, Designer, designFromEnv, designMessage, designRequest, parseDesigns } from '../../src/agent/design';

const turn = (o: Partial<{ minutesLeft: number; green: boolean; lastEditFailed: boolean; thrash: boolean }> = {}) => ({
  minutesLeft: 9,
  green: false,
  lastEditFailed: false,
  thrash: false,
  ...o,
});

describe('designer', () => {
  test('due after N failed checks without a gain; a pass resets; begin clears the best score', () => {
    const d = new Designer({ stallChecks: 2, max: 5 });
    d.onCheck(true, 3);
    d.onCheck(true, 3);
    expect(d.due(turn())).toBe(false);
    d.onCheck(true, 1);
    expect(d.due(turn())).toBe(true);
    d.begin();
    expect(d.due(turn())).toBe(false);
    d.onCheck(true, 0); // the new design starts low: still a new best
    d.onCheck(true, 0);
    expect(d.stale).toBe(1);
    d.onCheck(false, 9);
    expect(d.stale).toBe(0);
  });

  test('thrash counts; green, a failed edit, little time or max reached block it', () => {
    const d = new Designer({ stallChecks: 99, max: 1 });
    expect(d.due(turn({ thrash: true }))).toBe(true);
    expect(d.due(turn({ thrash: true, green: true }))).toBe(false);
    expect(d.due(turn({ thrash: true, lastEditFailed: true }))).toBe(false);
    expect(d.due(turn({ thrash: true, minutesLeft: DESIGN.minMinutes - 0.5 }))).toBe(false);
    d.begin();
    expect(d.due(turn({ thrash: true }))).toBe(false);
  });

  test('env: off unless ANU_DESIGN=1', () => {
    expect(designFromEnv({})).toBeNull();
    expect(designFromEnv({ ANU_DESIGN: '1' })).toMatchObject({ stallChecks: DESIGN.stallChecks, max: DESIGN.max });
    expect(designFromEnv({ ANU_DESIGN: '1', ANU_DESIGN_CHECKS: '4', ANU_DESIGN_MAX: 'x' })).toMatchObject({ stallChecks: 4, max: DESIGN.max });
  });
});

describe('design call', () => {
  test('request carries task, tests, code, check output and earlier rejections', () => {
    const q = designRequest({ task: 'TASK', tests: 'TESTS', code: 'CODE', checkTail: 'FAIL x', rejected: ['old one'] });
    for (const s of ['TASK', 'TESTS', 'CODE', 'FAIL x', '- old one', 'REJECTED:', 'A:', 'C:']) expect(q).toContain(s);
    expect(designRequest({ task: 'T', tests: '', code: 'C', checkTail: '', rejected: [] })).not.toContain('already tried');
  });

  test('parse: plain, bold, list marks, continuation lines, think blocks; none means null', () => {
    const t = `<think>A: not this</think>
**REJECTED:** left() returns unique_ptr by value
- **A:** accessors return const std::unique_ptr<binary_tree>& so the tests can bind them
  and insert recurses on the owning pointer.
B) shared_ptr nodes with a raw parent
C. an index-based vector of nodes`;
    const d = parseDesigns(t)!;
    expect(d.rejected).toBe('left() returns unique_ptr by value');
    expect(d.options).toHaveLength(3);
    expect(d.options[0]).toBe('accessors return const std::unique_ptr<binary_tree>& so the tests can bind them and insert recurses on the owning pointer.');
    expect(d.options[2]).toBe('an index-based vector of nodes');
    expect(parseDesigns('I think the design is fine.')).toBeNull();
    expect(parseDesigns('A: short')).toBeNull();
    expect(parseDesigns('A: explicit frame state with pins standing')!.rejected).toContain('previous attempt');
  });

  test('request offers a BUG verdict for a sound design with a local defect', () => {
    const q = designRequest({ task: 'T', tests: '', code: 'C', checkTail: '', rejected: [] });
    expect(q).toContain('BUG:');
    expect(q).not.toContain('the problem is the design, not a detail');
  });

  test('parse: a BUG line keeps the design and carries the diagnosis; it wins over design lines', () => {
    const d = parseDesigns(`**BUG:** the bound check compares the signed partial sum with bounds built from absolute weights;
  compute bounds from signed weights.
A: column carry solver with explicit carries`)!;
    expect(d.bug).toBe('the bound check compares the signed partial sum with bounds built from absolute weights; compute bounds from signed weights.');
    expect(parseDesigns('BUG: off')).toBeNull();
    expect(parseDesigns(`REJECTED: x
A: explicit frame state with pins standing`)!.bug).toBeUndefined();
  });

  test('fresh-start message names the rejected designs, the chosen one, the saved files and the check', () => {
    const m = designMessage({ n: 1, minutesLeft: 6, rejected: ['frame from roll index'], chosen: 'explicit state', others: ['B design'], attemptDir: '.anu/design-1', check: 'go test', checkTail: 'FAIL TestX', facts: 'FACTS' });
    for (const s of ['# New design 1', '- frame from roll index', 'reset to the starting files', 'About 6 min', 'explicit state', '- B design', '.anu/design-1/', '`go test`', 'FAIL TestX', 'FACTS', 'from scratch']) expect(m).toContain(s);
  });
});

describe('design switch guards', () => {
  const t = (o: Partial<{ minutesLeft: number; green: boolean; lastEditFailed: boolean; thrash: boolean; turn: number }> = {}) => ({
    minutesLeft: 9, green: false, lastEditFailed: false, thrash: true, ...o,
  });

  test('work floor: no switch before floorTurns under the current design, counted from the last switch', () => {
    const d = new Designer({ stallChecks: 99, max: 5, floorTurns: 20 });
    expect(d.due(t({ turn: 9 }))).toBe(false);
    expect(d.due(t({ turn: 20 }))).toBe(true);
    d.begin(20);
    expect(d.due(t({ turn: 30 }))).toBe(false);
    expect(d.due(t({ turn: 40 }))).toBe(true);
    expect(d.due(t())).toBe(true); // no turn given: no floor
  });

  test('near-miss guard: no switch once 75% passed under this design; a new design starts over', () => {
    const d = new Designer({ stallChecks: 99, max: 5, floorTurns: 0 });
    d.onCheck(true, 5, { passed: 6, total: 9 });
    expect(d.due(t())).toBe(true);
    d.onCheck(true, 7, { passed: 7, total: 9 });
    expect(d.due(t())).toBe(false);
    d.begin(3);
    expect(d.bestShare).toBe(0);
    expect(d.due(t())).toBe(true);
  });

  test('env: ANU_DESIGN_FLOOR and ANU_DESIGN_NEAR override the defaults', () => {
    expect(designFromEnv({ ANU_DESIGN: '1' })).toMatchObject({ floorTurns: DESIGN.floorTurns, nearMiss: DESIGN.nearMiss });
    expect(designFromEnv({ ANU_DESIGN: '1', ANU_DESIGN_FLOOR: '0', ANU_DESIGN_NEAR: '2' })).toMatchObject({ floorTurns: 0, nearMiss: 2 });
  });
});
