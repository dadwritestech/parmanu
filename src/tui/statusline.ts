import type { Env } from '../config/settings';

/** What the status line command reads as JSON on stdin. */
export interface StatusInput {
  version: string;
  cwd: string;
  model: string;
  session_id: string;
  mode?: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  context_used?: number;
  context_window?: number;
}

export type RunStatus = (cmd: string, stdin: string) => Promise<string>;

/** Runs the command on this machine's shell (not ANU_EXEC) and gives its stdout; 2 s at most. */
export function runStatusCommand(env: Env): RunStatus {
  return async (cmd, stdin) => {
    const argv = env.ANU_SHELL ? [env.ANU_SHELL, '-c', cmd] : process.platform === 'win32' ? ['bash', '-c', cmd] : ['sh', '-c', cmd];
    const p = Bun.spawn(argv, { stdin: new TextEncoder().encode(stdin), stdout: 'pipe', stderr: 'ignore' });
    const timer = setTimeout(() => p.kill(), 2000);
    try {
      const out = await new Response(p.stdout).text();
      await p.exited;
      return out;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * ANU_STATUS_LINE: a command whose first output line replaces the footer's right side. It runs again when what it
 * reads changes, one run at a time; a run that fails keeps the last line.
 */
export class StatusLine {
  text = '';
  private running = false;
  private next: StatusInput | null = null;
  private last = '';

  constructor(
    private readonly cmd: string,
    private readonly onChange: () => void,
    private readonly run: RunStatus,
  ) {}

  update(input: StatusInput): void {
    const key = JSON.stringify(input);
    if (key === this.last) return;
    this.last = key;
    if (this.running) {
      this.next = input;
      return;
    }
    void this.exec(input);
  }

  /** Resolves when no run is going (tests). */
  async idle(): Promise<void> {
    while (this.running) await Bun.sleep(5);
  }

  private async exec(input: StatusInput): Promise<void> {
    this.running = true;
    try {
      const line = (await this.run(this.cmd, JSON.stringify(input))).split(/\r?\n/)[0]!.trimEnd();
      if (line !== this.text) {
        this.text = line;
        this.onChange();
      }
    } catch {
      // Keep the last line.
    } finally {
      this.running = false;
      const n = this.next;
      this.next = null;
      if (n) void this.exec(n);
    }
  }
}
