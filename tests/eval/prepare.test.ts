import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listExercises } from '../../src/eval/exercise';
import { prepareExercise, testCommand, unskip } from '../../src/eval/prepare';
import { makeBench } from '../helpers/bench';

test('unskip enables skipped JS and Java tests and leaves other languages alone', () => {
  expect(unskip('javascript', "xtest('a', () => {});\n  xtest('b'")).toBe("test('a', () => {});\n  test('b'");
  expect(unskip('java', '    @Test\n    @Disabled("Remove to run test")\n    public void x() {}\n')).toBe('    @Test\n    public void x() {}\n');
  expect(unskip('java', '@Disabled("x")\r\n@Test\r\n')).toBe('@Test\r\n');
  expect(unskip('python', '@pytest.mark.skip\n')).toBe('@pytest.mark.skip\n');
});

test('testCommand mounts the exercise read-only with no network', () => {
  const cmd = testCommand('python', '/tmp/x/two-fer', 'img:1');
  expect(cmd).toStartWith('docker run --rm --network none --mount type=bind,src=');
  expect(cmd).toEndWith('/tmp/x/two-fer,dst=/work,readonly img:1 anu-test python');
  expect(cmd).not.toContain('\\');
  expect(() => testCommand('python', '/tmp/has space/x')).toThrow('space');
});

test('prepareExercise copies without .meta and .docs, unskips tests, writes config and commits', () => {
  const leap = listExercises(makeBench()).find((e) => e.id === 'java/leap')!;
  const dir = join(mkdtempSync(join(tmpdir(), 'parmanu-prep-')), 'leap');
  const p = prepareExercise(leap, dir, 'img:1');
  expect(p.dir).toBe(dir);
  expect(existsSync(join(dir, '.meta'))).toBe(false);
  expect(existsSync(join(dir, '.docs'))).toBe(false);
  expect(readFileSync(join(dir, 'src/test/java/LeapTest.java'), 'utf8')).not.toContain('@Disabled(');
  expect(p.verify).toEndWith('img:1 anu-test java');
  expect(Bun.TOML.parse(readFileSync(join(dir, 'anu.toml'), 'utf8'))).toEqual({ verify: p.verify });
  expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toContain(p.verify);
  expect(Bun.spawnSync(['git', 'status', '--porcelain'], { cwd: dir }).stdout.toString()).toBe('');
  expect(Bun.spawnSync(['git', 'log', '--format=%s'], { cwd: dir }).stdout.toString().trim()).toBe('pristine exercise');
});

test('prepareExercise replaces an earlier copy and skips .approaches', () => {
  const twoFer = listExercises(makeBench()).find((e) => e.id === 'python/two-fer')!;
  const dir = join(mkdtempSync(join(tmpdir(), 'parmanu-prep-')), 'two-fer');
  prepareExercise(twoFer, dir, 'img:1');
  writeFileSync(join(dir, 'junk.txt'), 'left over');
  prepareExercise(twoFer, dir, 'img:1');
  expect(existsSync(join(dir, 'junk.txt'))).toBe(false);
  expect(existsSync(join(dir, '.approaches'))).toBe(false);
  expect(readFileSync(join(dir, 'two_fer.py'), 'utf8')).toContain('pass');
});
