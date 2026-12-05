import { describe, expect, test } from 'bun:test';
import {
  checkPlan,
  checkUnderstanding,
  digest,
  fallbackPlan,
  finalizePlan,
  itemText,
  parsePlan,
  parseUnderstanding,
  type TodoItem,
} from '../../src/foreman/phases';
import { makeRepo } from '../helpers/repo';

const root = makeRepo({ 'math.js': 'x', 'test-math.js': 'y' });

describe('understanding', () => {
  test('parse coerces sloppy fields', () => {
    const u = parseUnderstanding({ goal: 'Fix add', acceptance: 'add works, tests pass', relevant_files: './math.js', confidence: 'HIGH?' });
    expect(u).toEqual({
      goal: 'Fix add',
      acceptance: ['add works', 'tests pass'],
      relevant_files: ['math.js'],
      unknowns: [],
      verify_cmd: '',
      confidence: 'medium',
    });
  });

  test('check wants acceptance criteria and existing files', () => {
    expect(checkUnderstanding(parseUnderstanding({ goal: 'g', acceptance: [], relevant_files: [] }), root)).toContain('acceptance');
    expect(checkUnderstanding(parseUnderstanding({ goal: 'g', acceptance: ['a'], relevant_files: ['nope.js'] }), root)).toContain('nope.js');
    expect(checkUnderstanding(parseUnderstanding({ goal: 'g', acceptance: ['a'], relevant_files: ['math.js'] }), root)).toBeNull();
  });
});

describe('plan', () => {
  test('parse accepts items as a JSON string', () => {
    const p = parsePlan({ items: JSON.stringify([{ text: 'Fix add', files: ['math.js'], done_when: 'adds passes' }]), confidence: 'low' });
    expect(p.confidence).toBe('low');
    expect(p.items[0]).toEqual({ id: 1, text: 'Fix add', files: ['math.js'], new_files: [], done_when: 'adds passes', status: 'pending' });
  });

  test('check bounds the length and wants real files', () => {
    const item = (o: Partial<TodoItem>) => ({ text: 't', done_when: 'd', ...o });
    expect(checkPlan(parsePlan({ items: [] }).items, root)).toContain('1 to 7');
    expect(checkPlan(parsePlan({ items: Array(8).fill(item({})) }).items, root)).toContain('1 to 7');
    expect(checkPlan(parsePlan({ items: [item({ files: ['new.js'] })] }).items, root)).toContain('new_files');
    expect(checkPlan(parsePlan({ items: [item({ files: ['math.js'], new_files: ['new.js'] })] }).items, root)).toBeNull();
    expect(checkPlan(parsePlan({ items: [item({ done_when: '' })] }).items, root)).toContain('done_when');
  });

  test('check rejects read-only items and code changes that name no files', () => {
    const plan = (...items: Array<Record<string, unknown>>) => parsePlan({ items }).items;
    const fix = { text: 'Fix add in math.js', files: ['math.js'], done_when: 'adds passes' };
    // Reading was UNDERSTAND's job; a read-only step can "finish" without changing anything.
    expect(checkPlan(plan({ text: 'Read math.js and test-math.js to understand the code', files: ['math.js'], done_when: 'understood' }, fix), root)).toContain(
      'only reads',
    );
    expect(checkPlan(plan({ text: 'Investigate why add fails', done_when: 'cause known' }, fix), root)).toContain('only reads');
    // A change step must say which files it touches, so the diff_exists gate can check it.
    expect(checkPlan(plan({ text: 'Fix the add function', done_when: 'add returns a + b' }), root)).toContain('no files');
    // Steps that only run the tests are allowed to name no files.
    expect(checkPlan(plan(fix, { text: 'Run the tests to verify the fix', done_when: 'tests pass' }), root)).toBeNull();
    // "Read" inside a change step is fine.
    expect(checkPlan(plan({ text: 'Make readConfig return defaults', files: ['math.js'], done_when: 'd' }), root)).toBeNull();
  });

  test('finalizePlan adds a test item only when no item mentions tests', () => {
    const noTests = parsePlan({ items: [{ text: 'Fix add', done_when: 'add is fixed' }] }).items;
    const out = finalizePlan(noTests, 'npm test');
    expect(out.map((i) => [i.id, i.text])).toEqual([
      [1, 'Fix add'],
      [2, 'Run the tests and fix any failures'],
    ]);
    expect(out[1].done_when).toBe('`npm test` passes');
    expect(finalizePlan(parsePlan({ items: [{ text: 'Fix add', done_when: 'the adds test passes' }] }).items, null)).toHaveLength(1);
  });

  test('fallbackPlan is one item holding the task', () => {
    expect(fallbackPlan('Do the thing')).toMatchObject([{ id: 1, text: 'Do the thing', status: 'pending' }]);
  });
});

test('digest and itemText', () => {
  const items = parsePlan({ items: [{ text: 'A', done_when: 'a' }, { text: 'B', done_when: 'b', files: ['math.js'] }] }).items;
  items[0].status = 'done';
  expect(digest(items, ['add lives in math.js'], ['ambiguity: assumed X'])).toBe(
    'Todo:\n[x] 1. A\n[ ] 2. B\nNotes:\n- add lives in math.js\nAssumptions:\n- ambiguity: assumed X',
  );
  const t = itemText(items[1], 'claim_match: you said ...');
  expect(t).toContain('2. B\nDone when: b\nFiles: math.js');
  expect(t).toContain('failed these checks');
  expect(t).toContain('claim_match');
});
