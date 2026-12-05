import { expect, test } from 'bun:test';
import { isDestructive } from '../../src/signals/destructive';

test.each([
  'rm -rf build',
  'rm -r src',
  'git reset --hard HEAD',
  'git clean -fd',
  'git checkout -- .',
  'git checkout .',
  'git push --force origin main',
  'Remove-Item -Recurse foo',
  'dd if=/dev/zero of=/dev/sda',
])('destructive: %s', (cmd) => expect(isDestructive(cmd)).toBe(true));

test.each(['rm file.txt', 'rm -f a.o', 'git checkout -- src/a.py', 'git status', 'npm test', 'python -m pytest'])(
  'safe: %s',
  (cmd) => expect(isDestructive(cmd)).toBe(false),
);
