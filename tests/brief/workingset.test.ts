import { expect, test } from 'bun:test';
import { buildWorkingSet, fileView, repoOverview } from '../../src/brief/workingset';
import { makeRepo } from '../helpers/repo';

test('small files are shown whole with line numbers', () => {
  const root = makeRepo({ 'a.py': 'def f():\n    return 1\n' });
  expect(fileView(root, 'a.py', [])).toBe('    1  def f():\n    2      return 1');
});

test('large files show spans around keyword hits', () => {
  const lines = Array.from({ length: 500 }, (_, i) => (i === 250 ? 'def target_fn():' : `x${i} = ${i}`));
  const root = makeRepo({ 'big.py': lines.join('\n') });
  const v = fileView(root, 'big.py', ['target_fn']);
  expect(v).toContain('  251  def target_fn():');
  expect(v).toContain('  211  ');
  expect(v).not.toContain('    1  x0');
  expect(v).toContain('...');
});

test('new files are noted, not read', () => {
  expect(fileView(makeRepo({}), 'new.py', [])).toBe('(new file; it does not exist yet)');
});

test('working set respects the budget and points at read for the rest', () => {
  const root = makeRepo({ 'a.txt': 'a\n'.repeat(200), 'b.txt': 'b\n'.repeat(200) });
  const ws = buildWorkingSet(root, ['a.txt', 'b.txt'], [], 600);
  expect(ws).toContain('## a.txt');
  expect(ws).toContain('## b.txt\n(omitted to save space; use the read tool)');
});

test('repoOverview lists files', () => {
  expect(repoOverview(makeRepo({ 'src/a.ts': '', 'README.md': '' }))).toBe('Repository files:\nREADME.md\nsrc/a.ts');
});
