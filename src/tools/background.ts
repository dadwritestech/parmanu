import { isDestructive } from '../signals/destructive';
import { fsSearchRefusal, searchesWholeFilesystem } from './bash';
import { killTree } from './procs';
import { cleanEnv, execPrefix, plainExit, shellArgv } from './shell';
import { ToolError, type Tool } from './types';

/** Most output a job keeps; older output is dropped from the front. */
const KEEP = 200_000;
/** Most new output one bash_output call returns. */
const SHOW = 30_000;

export interface Job {
  id: string;
  cmd: string;
  pid: number;
  out: string;
  /** How much of out the model has already read (an offset into out). */
  read: number;
  /** Characters dropped from the front of out. */
  dropped: number;
  code: number | null;
}

/** Starts a shell for a command and returns its pid, a way to read its output, and its exit. */
export type Spawn = (cmd: string, cwd: string) => { pid: number; streams: ReadableStream<Uint8Array>[]; exited: Promise<number> };

const hostSpawn: Spawn = (cmd, cwd) => {
  const env = cleanEnv();
  const p = Bun.spawn(shellArgv(execPrefix(env).length ? cmd : plainExit(cmd), env), { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  return { pid: p.pid, streams: [p.stdout, p.stderr], exited: p.exited };
};

/**
 * Shells the chat leaves running (a dev server, a watcher, a long build). They are not tracked with the turn's
 * shells, so Esc does not stop them; killAll here (on close) does.
 */
export class BackgroundShells {
  private jobs = new Map<string, Job>();
  private n = 0;

  constructor(private spawn: Spawn = hostSpawn) {}

  start(cmd: string, cwd: string): Job {
    const s = this.spawn(cmd, cwd);
    const job: Job = { id: `bg${++this.n}`, cmd, pid: s.pid, out: '', read: 0, dropped: 0, code: null };
    this.jobs.set(job.id, job);
    const done = s.streams.map((st) => this.pump(job, st));
    void Promise.all([s.exited, ...done]).then(([code]) => {
      job.code = code;
    });
    return job;
  }

  private async pump(job: Job, stream: ReadableStream<Uint8Array>): Promise<void> {
    const dec = new TextDecoder();
    try {
      for await (const chunk of stream) this.append(job, dec.decode(chunk, { stream: true }));
    } catch {
      // the stream closed under a kill
    }
  }

  private append(job: Job, text: string): void {
    job.out += text;
    const over = job.out.length - KEEP;
    if (over > 0) {
      job.out = job.out.slice(over);
      job.dropped += over;
      job.read = Math.max(0, job.read - over);
    }
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  list(): Job[] {
    return [...this.jobs.values()];
  }

  /** The output since the last read, and where the job stands. */
  output(id: string): string {
    const job = this.jobs.get(id);
    if (!job) throw new ToolError(`no background shell ${id}`);
    let fresh = job.out.slice(job.read);
    job.read = job.out.length;
    if (fresh.length > SHOW) fresh = `[${fresh.length - SHOW} earlier characters not shown]\n${fresh.slice(-SHOW)}`;
    const state = job.code === null ? 'running' : `exit code ${job.code}`;
    return `${id} (${state})\n${fresh || '(no new output)'}`;
  }

  kill(id: string): string {
    const job = this.jobs.get(id);
    if (!job) throw new ToolError(`no background shell ${id}`);
    if (job.code !== null) return `${id} had already exited (exit code ${job.code})`;
    killTree(job.pid);
    return `${id} killed`;
  }

  /** Kills every job still running; returns how many there were. */
  killAll(): number {
    const running = this.list().filter((j) => j.code === null);
    for (const j of running) killTree(j.pid);
    return running.length;
  }
}

export function backgroundTools(shells: BackgroundShells): Tool[] {
  return [
    {
      readOnly: false,
      schema: {
        name: 'bash_background',
        description:
          'Start a shell command that keeps running (a dev server, a watcher, a long build) and return its id at once. Read its output with bash_output; stop it with bash_kill.',
        parameters: { type: 'object', properties: { cmd: { type: 'string' } }, required: ['cmd'] },
      },
      async run(args, ctx) {
        const cmd = typeof args.cmd === 'string' ? args.cmd : typeof args.command === 'string' ? args.command : '';
        if (!cmd.trim()) throw new ToolError('cmd is required');
        if (searchesWholeFilesystem(cmd)) throw new ToolError(fsSearchRefusal(Boolean(ctx.lib)));
        if (isDestructive(cmd) && !(await ctx.approveDestructive(cmd))) {
          throw new ToolError(`blocked: "${cmd}" is destructive and was not approved. Find a non-destructive way.`);
        }
        const job = shells.start(cmd, ctx.root);
        return `started ${job.id}. Read its output with bash_output {"id": "${job.id}"}.`;
      },
    },
    {
      readOnly: true,
      schema: {
        name: 'bash_output',
        description: 'The new output of a background shell since you last read it, and whether it is still running.',
        parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      },
      async run(args) {
        return shells.output(String(args.id ?? ''));
      },
    },
    {
      readOnly: true,
      schema: {
        name: 'bash_kill',
        description: 'Stop a background shell and everything it started.',
        parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      },
      async run(args) {
        return shells.kill(String(args.id ?? ''));
      },
    },
  ];
}
