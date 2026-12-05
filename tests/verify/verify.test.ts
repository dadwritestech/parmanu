import { describe, expect, test } from 'bun:test';
import { resolveVerifyCmd, runVerify } from '../../src/verify/verify';
import { fixtureFiles, makeRepo } from '../helpers/repo';

describe('resolveVerifyCmd', () => {
  test('anu.toml wins', () => {
    const root = makeRepo({ 'anu.toml': 'verify = "make check"\n', 'Cargo.toml': '' });
    expect(resolveVerifyCmd(root, { rulesText: 'Run `npm test`' })).toEqual({ cmd: 'make check', source: 'config' });
  });

  test('then a backticked test command in the rules', () => {
    const root = makeRepo({ 'Cargo.toml': '' });
    expect(resolveVerifyCmd(root, { rulesText: 'Always run `pytest -q tests/` before committing.' })).toEqual({
      cmd: 'pytest -q tests/',
      source: 'rules',
    });
  });

  test.each([
    [{ 'package.json': '{"scripts":{"test":"vitest run"}}' }, 'npm test'],
    [{ 'Cargo.toml': '' }, 'cargo test'],
    [{ 'go.mod': 'module x' }, 'go test -v ./...'],
    [{ gradlew: '', 'build.gradle': '' }, './gradlew test --offline'],
    [{ 'build.gradle.kts': '' }, 'gradle test --offline'],
    [{ 'CMakeLists.txt': '' }, 'cmake -S . -B build && cmake --build build && ctest --test-dir build --output-on-failure'],
    [{ 'test_thing.py': '' }, 'python -m pytest -rA'],
  ])('detects %p', (files, cmd) => {
    expect(resolveVerifyCmd(makeRepo(files as Record<string, string>), {})).toEqual({ cmd, source: 'detected' });
  });

  test('ignores the npm placeholder test script', () => {
    const root = makeRepo({ 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' });
    expect(resolveVerifyCmd(root, {})).toBeNull();
  });

  test('falls back to the guess', () => {
    expect(resolveVerifyCmd(makeRepo({ 'a.txt': '' }), { guess: 'make test' })).toEqual({ cmd: 'make test', source: 'guess' });
  });
});

test('runVerify runs the command and parses the report', async () => {
  const root = makeRepo(fixtureFiles('js-add'));
  const v = resolveVerifyCmd(root, {})!;
  const run = await runVerify(v.cmd, root, 60_000);
  expect(run.code).not.toBe(0);
  expect(run.report).toMatchObject({ framework: 'tap', collected: 2, passed: 1, failed: 1 });
});
