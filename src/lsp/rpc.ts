import { type ChildProcess, spawn } from 'node:child_process';

/** A request that failed, timed out, or went to a server that is gone. */
export class RpcError extends Error {}

type Handler = (params: unknown) => void;
interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
interface Message {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
}

/**
 * JSON-RPC 2.0 over a child process's stdio with the LSP framing (a Content-Length header, a blank line, the body).
 * Requests carry ids and time out; the server's notifications go to handlers; the server's own requests
 * (workspace/configuration, window/workDoneProgress/create) are answered with null so it never waits on us.
 */
export class LspRpc {
  private buf = Buffer.alloc(0);
  private next = 1;
  private pending = new Map<number, Pending>();
  private handlers = new Map<string, Handler[]>();
  private dead: string | null = null;
  /** The last lines the server wrote to stderr, for error messages. */
  readonly stderr: string[] = [];

  constructor(
    private proc: ChildProcess,
    private timeoutMs = 30_000,
  ) {
    proc.stdout?.on('data', (d: Buffer) => this.feed(d));
    proc.stderr?.on('data', (d: Buffer) => {
      this.stderr.push(...String(d).split(/\r?\n/).filter(Boolean));
      if (this.stderr.length > 20) this.stderr.splice(0, this.stderr.length - 20);
    });
    proc.stdin?.on('error', () => {});
    proc.on('error', (e) => this.fail(`could not start (${e.message})`));
    proc.on('exit', (code) => this.fail(`exited (code ${code})`));
  }

  /** Starts `command` in `cwd` and talks to it. */
  static spawn(command: string[], cwd: string, timeoutMs?: number): LspRpc {
    const proc = spawn(command[0]!, command.slice(1), { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    return new LspRpc(proc, timeoutMs);
  }

  /** Why the server is gone, or null while it runs. */
  get gone(): string | null {
    return this.dead;
  }

  on(method: string, h: Handler): void {
    this.handlers.set(method, [...(this.handlers.get(method) ?? []), h]);
  }

  request(method: string, params: unknown, timeoutMs = this.timeoutMs): Promise<unknown> {
    if (this.dead) return Promise.reject(new RpcError(`the language server ${this.dead}`));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcError(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (!this.dead) this.send({ jsonrpc: '2.0', method, params });
  }

  private send(msg: Record<string, unknown>): void {
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    this.proc.stdin?.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]));
  }

  private feed(d: Buffer): void {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const end = this.buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const m = /content-length:\s*(\d+)/i.exec(this.buf.subarray(0, end).toString('ascii'));
      if (!m) {
        this.buf = this.buf.subarray(end + 4);
        continue;
      }
      const len = Number(m[1]);
      if (this.buf.length < end + 4 + len) return;
      const body = this.buf.subarray(end + 4, end + 4 + len).toString('utf8');
      this.buf = this.buf.subarray(end + 4 + len);
      let msg: Message;
      try {
        msg = JSON.parse(body) as Message;
      } catch {
        continue;
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: Message): void {
    if (msg.method !== undefined && msg.id !== undefined) {
      const items = (msg.params as { items?: unknown[] } | undefined)?.items;
      const result = msg.method === 'workspace/configuration' && Array.isArray(items) ? items.map(() => null) : null;
      this.send({ jsonrpc: '2.0', id: msg.id, result });
      return;
    }
    if (msg.method !== undefined) {
      for (const h of this.handlers.get(msg.method) ?? []) h(msg.params);
      return;
    }
    const p = typeof msg.id === 'number' ? this.pending.get(msg.id) : undefined;
    if (!p) return;
    this.pending.delete(msg.id as number);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new RpcError(`${p.method}: ${msg.error.message ?? 'failed'}`));
    else p.resolve(msg.result ?? null);
  }

  private fail(why: string): void {
    if (this.dead) return;
    this.dead = why;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new RpcError(`the language server ${why}`));
    }
    this.pending.clear();
  }

  /** Asks the server to shut down and exit; kills it if it is still there after a second. */
  async close(): Promise<void> {
    if (!this.dead) {
      await this.request('shutdown', null, 1_000).catch(() => {});
      this.notify('exit', null);
    }
    if (this.dead) return;
    await new Promise<void>((r) => {
      const t = setTimeout(r, 1_000);
      this.proc.once('exit', () => {
        clearTimeout(t);
        r();
      });
    });
    if (!this.dead) this.proc.kill();
  }
}
