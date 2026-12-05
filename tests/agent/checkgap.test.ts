import { describe, expect, test } from 'bun:test';
import { assertGap, gapNote, scriptOf } from '../../src/agent/checkgap';

const SCRIPT = ['import mod', 'r = mod.run()', 'assert r.a == 1, "part 1"', 'print("part 1 ok")', 'assert r.b == 2', 'self.assertEqual(r.c, 3)', ''].join('\n');
const TB = 'Traceback (most recent call last):\n  File "/repo/check_issue.py", line 3, in <module>\n    assert r.a == 1\nAssertionError: part 1';
const read = (f: string) => (f === 'check_issue.py' ? SCRIPT : null);

describe('assertGap', () => {
  test('assertions below the line the script stopped at are reported', () => {
    const gap = assertGap('timeout 600 python check_issue.py', 1, TB, read);
    expect(gap).toEqual([
      { line: 5, text: 'assert r.b == 2' },
      { line: 6, text: 'self.assertEqual(r.c, 3)' },
    ]);
    expect(gapNote(scriptOf('python ./check_issue.py'), gap)).toContain('2 later assertions in check_issue.py never ran');
  });

  test('nothing for passing runs, timeouts, test runners, or a stop at the last assertion', () => {
    expect(assertGap('python check_issue.py', 0, TB, read)).toEqual([]);
    expect(assertGap('python check_issue.py', 124, TB, read)).toEqual([]);
    expect(assertGap('python -m pytest check_issue.py', 1, TB, read)).toEqual([]);
    expect(assertGap('python check_issue.py', 1, TB.replace('line 3', 'line 6'), read)).toEqual([]);
    expect(gapNote('x.py', [])).toBe('');
  });
});
