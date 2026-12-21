import { expect, test } from 'bun:test';
import { bashTool, hostGit } from '../../src/tools/bash';
import { cleanEnv, pipefail, runShell } from '../../src/tools/shell';
import { makeCtx } from '../helpers/ctx';
import { makeRepo } from '../helpers/repo';

test('runShell captures stdout, stderr and the exit code', async () => {
  const r = await runShell('echo out; echo err 1>&2; exit 3', makeRepo({}), 10_000);
  expect(r.code).toBe(3);
  expect(r.output).toContain('out');
  expect(r.output).toContain('err');
  expect(r.timedOut).toBe(false);
});

test('runShell times out', async () => {
  const r = await runShell('sleep 5', makeRepo({}), 300);
  expect(r.timedOut).toBe(true);
  expect(r.code).toBe(124);
});

test('cleanEnv drops parmanu secrets', () => {
  const env = cleanEnv({ PATH: '/bin', ANU_API_KEY: 'k', ANU_LLAMAFORGE_CONFIG: '/c.json' });
  expect(env).toEqual({ PATH: '/bin' });
});

test('bash tool reports the exit code', async () => {
  const out = await bashTool.run({ cmd: 'echo hi' }, makeCtx(makeRepo({})));
  expect(out).toBe('exit code 0\nhi\n');
});

test('bash tool blocks destructive commands unless approved', async () => {
  const root = makeRepo({});
  await expect(bashTool.run({ cmd: 'rm -rf src' }, makeCtx(root))).rejects.toThrow('destructive');
  const ok = await bashTool.run({ cmd: 'rm -rf nothing-here' }, makeCtx(root, { approveDestructive: async () => true }));
  expect(ok).toStartWith('exit code 0');
});

test('hostGit: only git with text filters, no redirection or other programs', () => {
  expect(hostGit('git diff HEAD -- a.py | head -50')).toBe(true);
  expect(hostGit('git status --short && git log --oneline -5')).toBe(true);
  expect(hostGit('git stash && python t.py && git stash pop')).toBe(false);
  expect(hostGit('git diff > out.txt')).toBe(false);
  expect(hostGit('cd sub && git diff')).toBe(false);
  expect(hostGit('git log -S"$(cat x)"')).toBe(false);
});

test('with ANU_EXEC, git-only commands run on the host with container paths mapped; others go through the prefix', async () => {
  const root = makeRepo({ 'a.txt': 'one\n' });
  const saved = process.env.ANU_EXEC;
  process.env.ANU_EXEC = 'echo CONTAINER -w /testbed';
  try {
    const ctx = makeCtx(root);
    const git = await bashTool.run({ cmd: 'git log --oneline -- /testbed/a.txt | wc -l' }, ctx);
    expect(git).toMatch(/^exit code 0\n\s*1\s*$/);
    expect(await bashTool.run({ cmd: 'ls' }, ctx)).toContain('CONTAINER');
  } finally {
    if (saved === undefined) delete process.env.ANU_EXEC;
    else process.env.ANU_EXEC = saved;
  }
});

test('a check piped through tail keeps the failing exit code', async () => {
  // cpp/meetup, java/sgf-parsing, rust/forth (heldout): `anu-test ... 2>&1 | tail -5` exited 0 while tests failed.
  const r = await runShell(pipefail('echo FAILED; exit 2 | tail -1; false | tail -1'), makeRepo({}), 10_000);
  expect(r.code).not.toBe(0);
  const ok = await runShell(pipefail('echo all good | tail -1'), makeRepo({}), 10_000);
  expect(ok.code).toBe(0);
});

// qwen3.5-9b wrote a whole page with one `cat > index.html <<EOF ... EOF` command: on Windows the command line passed
// the 32,767-character CreateProcess limit, Bun.spawn threw ENAMETOOLONG and the whole agent died (2 of 9 tasks).
test('runShell runs a command longer than the OS command-line limit', async () => {
  const root = makeRepo({});
  const body = 'x'.repeat(60_000);
  const r = await runShell(`cat > big.txt <<'EOF'\n${body}\nEOF\nwc -c < big.txt`, root, 20_000);
  expect(r.code).toBe(0);
  expect(r.output.trim()).toBe('60001');
});

test('runShell keeps $0-style args and exit codes for a long command', async () => {
  const r = await runShell(`# ${'y'.repeat(40_000)}\necho "$PWD" >/dev/null; exit 7`, makeRepo({}), 20_000);
  expect(r.code).toBe(7);
});

test('runShell turns a spawn failure into a tool error instead of throwing', async () => {
  const r = await runShell('echo hi', makeRepo({}) + '/no-such-dir', 5_000);
  expect(r.code).toBe(126);
  expect(r.output).toContain('could not start');
});
