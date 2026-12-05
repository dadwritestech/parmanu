import { expect, test } from 'bun:test';
import { BUDGETS, buildBrief, clipTokens, CORE_RULES } from '../../src/brief/brief';

const base = {
  phase: 'step' as const,
  phaseRules: 'Do only the current step.',
  rulesText: 'Use tabs.',
  skills: [{ name: 'tdd', description: 'test first', path: '/x' }],
  task: 'Fix add.',
};

test('system prompt is ordered core, rules, skills, phase', () => {
  const b = buildBrief(base);
  const i = (s: string) => b.system.indexOf(s);
  expect(i(CORE_RULES.slice(0, 20))).toBe(0);
  expect(i('Use tabs.')).toBeGreaterThan(0);
  expect(i('- tdd: test first')).toBeGreaterThan(i('Use tabs.'));
  expect(i('Do only the current step.')).toBeGreaterThan(i('- tdd: test first'));
});

test('two step briefs in one run share the whole system prompt', () => {
  expect(buildBrief({ ...base, item: 'step 1' }).system).toBe(buildBrief({ ...base, item: 'step 2' }).system);
});

test('user message includes only the sections given', () => {
  const b = buildBrief({ ...base, verifyCmd: 'npm test', item: 'Change add', workingSet: '## math.js\n...' });
  expect(b.user).toContain('# Task\nFix add.');
  expect(b.user).toContain('`npm test`');
  expect(b.user).toContain('# Your current step\nChange add');
  expect(b.user).not.toContain('# Progress so far');
});

test('the task is clipped to its budget', () => {
  const b = buildBrief({ ...base, task: 'x'.repeat(BUDGETS.task * 4 * 2) });
  expect(b.user).toContain('[... clipped]');
});

test('clipTokens leaves short text alone', () => {
  expect(clipTokens('abc', 10)).toBe('abc');
});
