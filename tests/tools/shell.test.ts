import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { bashTool, hostGit } from '../../src/tools/bash';
import { killStrays } from '../../src/tools/procs';
import { nulToDevNull } from '../../src/tools/devnull';
import { cleanEnv, pipefail, runShell, STILL_RUNNING } from '../../src/tools/shell';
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

// qwen3.5-9b ran `python3 -m http.server 8888 ... &` in two repair runs: the server kept the shell's pipes open, so
// the tool blocked for the full 300 s limit although the shell had returned at once.
test('runShell returns when the shell exits, even if a background child holds its output open', async () => {
  const t0 = Date.now();
  const r = await runShell('sleep 60 & echo started; exit 3', makeRepo({}), 20_000);
  expect(Date.now() - t0).toBeLessThan(8_000);
  expect(r.timedOut).toBe(false);
  expect(r.code).toBe(3);
  expect(r.output).toContain('started');
  expect(r.output).toContain(STILL_RUNNING);
  if (process.platform === 'win32') expect(killStrays()).toBeGreaterThan(0);
}, 30_000);

test('runShell keeps output printed just after the shell exits, and adds no note when nothing is left', async () => {
  const r = await runShell('(sleep 0.2; echo late) & echo early', makeRepo({}), 20_000);
  expect(r.output).toContain('early');
  expect(r.output).toContain('late');
  expect(r.output).not.toContain(STILL_RUNNING);
}, 30_000);

test('a timeout ends what the command started in the background', async () => {
  const root = makeRepo({});
  const r = await runShell('(sleep 6; echo alive > survived.txt) & sleep 60', root, 1_500);
  expect(r.timedOut).toBe(true);
  await Bun.sleep(8_000);
  expect(await Bun.file(`${root}/survived.txt`).exists()).toBe(false);
}, 30_000);

test('nulToDevNull: cmd-style redirections go to /dev/null, everything else stays', () => {
  const w = (s: string) => nulToDevNull(s, 'win32');
  expect(w('cd x 2>nul & git status >NUL 2>&1')).toBe('cd x 2>/dev/null & git status >/dev/null 2>&1');
  expect(w('a > nul; b &>nul; c >>nul|d')).toBe('a > /dev/null; b &>/dev/null; c >>/dev/null|d');
  for (const same of [
    'cmd /c "dir > nul"',
    "echo '2>nul'",
    'echo a >nul.txt',
    'echo a > nullfile',
    'echo a \\>nul',
    '# x >nul',
    "cat <<'EOF' > a.bat\ndir >nul\nEOF",
  ])
    expect(w(same)).toBe(same);
  expect(w("cat <<'EOF' > a.bat\ndir >nul\nEOF\nls 2>nul")).toBe("cat <<'EOF' > a.bat\ndir >nul\nEOF\nls 2>/dev/null");
  expect(nulToDevNull('a 2>nul', 'linux')).toBe('a 2>nul');
});

test.if(process.platform === 'win32')('a command with 2>nul leaves no file called nul, short or long', async () => {
  const root = makeRepo({});
  await runShell('ls nope 2>nul', root, 10_000);
  await runShell(`# ${'x'.repeat(9000)}\nls nope 2>nul`, root, 10_000);
  expect(readdirSync(root)).not.toContain('nul');
});

// Git bash runs a lone last command in its own place, and a command killed by a signal then ends with status 9 << 8.
// Bun keeps the low byte, which is 0, so a hanging test stopped by `timeout -s KILL` was recorded as a passing check.
// `timeout -s KILL` ends with 137 from GNU coreutils and with 124 from the one in Ubuntu 26.04.
test.each([
  ['timeout -s KILL 1 sleep 5', [124, 137]],
  [`bash -c 'kill -9 $$'`, [137]],
  [`bash -c 'kill -SEGV $$'`, [139]],
  [pipefail('timeout -s KILL 1 sleep 5'), [124, 137]],
  ['timeout 1 sleep 5', [124]],
  ['true', [0]],
  ['(exit 3)', [3]],
])('a command ended by a signal is not reported as a pass: %s', async (cmd, codes) => {
  const r = await runShell(cmd, makeRepo({}), 20_000);
  expect(r.timedOut).toBe(false);
  expect(codes).toContain(r.code!);
});

test('an unfinished heredoc gets nothing extra written into its file', async () => {
  const r = await runShell(`cat > a.txt <<'EOF'\nhello\nEOF\ncat a.txt; cat <<'END'\nlast`, makeRepo({}), 10_000);
  expect(r.output).toContain('hello\nlast');
  expect(r.output).not.toContain('exit $?');
});

test('bash does not run a command that holds a copied shortening note', async () => {
  const root = makeRepo({});
  const cmd = "cat > a.py <<'EOF'\nx = 1\n[... 1778 characters elided by the harness; the file on disk is the current version ...]\nEOF";
  await expect(bashTool.run({ cmd }, makeCtx(root))).rejects.toThrow('in full');
  expect(readdirSync(root)).not.toContain('a.py');
});
