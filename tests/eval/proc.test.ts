import { expect, test } from 'bun:test';
import { runProcess } from '../../src/eval/proc';

test('captures stdout, stderr and the exit code', async () => {
  const r = await runProcess([process.execPath, '-e', 'console.log("hi"); console.error("err"); process.exit(3)'], { cwd: '.', timeoutMs: 20_000 });
  expect(r).toMatchObject({ code: 3, timedOut: false });
  expect(r.stdout.trim()).toBe('hi');
  expect(r.stderr.trim()).toBe('err');
});

test('passes the environment it is given', async () => {
  const r = await runProcess([process.execPath, '-e', 'console.log(process.env.ANU_PROC_TEST)'], {
    cwd: '.',
    env: { ...process.env, ANU_PROC_TEST: 'yes' },
    timeoutMs: 20_000,
  });
  expect(r.stdout.trim()).toBe('yes');
});

test('kills a process that runs past the timeout', async () => {
  const r = await runProcess([process.execPath, '-e', 'setTimeout(() => {}, 60000)'], { cwd: '.', timeoutMs: 500 });
  expect(r.timedOut).toBe(true);
  expect(r.code).toBeNull();
  expect(r.ms).toBeLessThan(15_000);
}, 30_000);

test('keeps every byte of many tiny writes, including multi-byte characters split across chunks', async () => {
  const script = 'let i = 0; const t = setInterval(() => { for (let k = 0; k < 20; k++) process.stdout.write("é" + (i++) + String.fromCharCode(10)); if (i >= 4000) { clearInterval(t); } }, 1)';
  const r = await runProcess([process.execPath, '-e', script], { cwd: '.', timeoutMs: 60_000 });
  const lines = r.stdout.trim().split('\n');
  expect(lines.length).toBe(4000);
  expect(lines[3999]).toBe('é3999');
}, 90_000);
