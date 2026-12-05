import { expect, test } from 'bun:test';
import { evidenceProblem, parseDiagnosis } from '../../src/foreman/diagnose';

const report = 'AssertionError: expected 3 but got -1\n    at adds (test-math.js:4:10)';

test('evidence copied from the failure report or a file is accepted, even with different spacing', () => {
  expect(evidenceProblem('expected 3 but got -1', [report])).toBeNull();
  expect(evidenceProblem('return   a - b;', ['function add(a, b) {\n  return a - b;\n}'])).toBeNull();
});

test('evidence the run never saw, or too short to mean anything, is rejected', () => {
  expect(evidenceProblem('expected 4 but got 0', [report])).toContain('copied exactly');
  expect(evidenceProblem('-1', [report])).toContain('at least');
});

test('parseDiagnosis tolerates missing fields', () => {
  expect(parseDiagnosis({ cause: 'add subtracts' })).toEqual({ symptom: '', cause: 'add subtracts', evidence: '', next_action: '' });
});
