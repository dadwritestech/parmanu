import { describe, expect, test } from 'bun:test';
import { BackgroundShells, backgroundTools, type Spawn } from '../../src/tools/background';
import { ToolError, type ToolContext } from '../../src/tools/types';

/** A job whose output and exit the test drives. */
function fakeSpawn() {
  const ctl: { push(s: string): void; exit(code: number): void; cmds: string[] } = { push() {}, exit() {}, cmds: [] };
  const spawn: Spawn = (cmd) => {
    ctl.cmds.push(cmd);
    let c!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start: (x) => void (c = x) });
    let done!: (n: number) => void;
    const exited = new Promise<number>((r) => (done = r));
    ctl.push = (s) => c.enqueue(new TextEncoder().encode(s));
    ctl.exit = (n) => {
      c.close();
      done(n);
    };
    return { pid: 999_999, streams: [stream], exited };
  };
  return { spawn, ctl };
}

const ctx = (over: Partial<ToolContext> = {}) =>
  ({ root: '.', approveDestructive: async () => false, ...over }) as unknown as ToolContext;

describe('background shells', () => {
  test('bash_output returns only the new output and the state; exit code once it ends', async () => {
    const { spawn, ctl } = fakeSpawn();
    const shells = new BackgroundShells(spawn);
    const [start, output] = backgroundTools(shells);
    expect(await start!.run({ cmd: 'serve' }, ctx())).toStartWith('started bg1.');
    ctl.push('one\n');
    await Bun.sleep(5);
    expect(await output!.run({ id: 'bg1' }, ctx())).toBe('bg1 (running)\none\n');
    expect(await output!.run({ id: 'bg1' }, ctx())).toBe('bg1 (running)\n(no new output)');
    ctl.push('two\n');
    ctl.exit(3);
    await Bun.sleep(5);
    expect(await output!.run({ id: 'bg1' }, ctx())).toBe('bg1 (exit code 3)\ntwo\n');
    expect(shells.kill('bg1')).toBe('bg1 had already exited (exit code 3)');
    expect(shells.killAll()).toBe(0);
  });

  test('unknown ids, empty and destructive commands are refused', async () => {
    const { spawn, ctl } = fakeSpawn();
    const [start, output, kill] = backgroundTools(new BackgroundShells(spawn));
    expect(output!.run({ id: 'bg7' }, ctx())).rejects.toThrow(ToolError);
    expect(kill!.run({ id: 'bg7' }, ctx())).rejects.toThrow('no background shell bg7');
    expect(start!.run({ cmd: ' ' }, ctx())).rejects.toThrow('cmd is required');
    expect(start!.run({ cmd: 'rm -rf /' }, ctx())).rejects.toThrow('destructive');
    expect(start!.run({ cmd: 'find / -name x' }, ctx())).rejects.toThrow('whole filesystem');
    expect(ctl.cmds).toEqual([]);
  });

  test('a real shell: output arrives while it runs, bash_kill stops it', async () => {
    const shells = new BackgroundShells();
    const job = shells.start('echo ready; sleep 30', process.cwd());
    for (let i = 0; i < 100 && !job.out.includes('ready'); i++) await Bun.sleep(50);
    expect(shells.output(job.id)).toBe(`${job.id} (running)\nready\n`);
    expect(shells.kill(job.id)).toBe(`${job.id} killed`);
    for (let i = 0; i < 100 && job.code === null; i++) await Bun.sleep(50);
    expect(job.code).not.toBeNull();
  }, 15_000);
});

test('a background command ended by a signal is not reported as a pass', async () => {
  const shells = new BackgroundShells();
  const job = shells.start('timeout -s KILL 1 sleep 5', process.cwd());
  for (let i = 0; i < 100 && job.code === null; i++) await Bun.sleep(100);
  expect([124, 137]).toContain(job.code!); // 137 from GNU timeout, 124 from the one in Ubuntu 26.04
});
