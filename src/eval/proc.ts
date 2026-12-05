export interface ProcResult {
  /** null when the process was killed for running too long. */
  code: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  ms: number;
}

export interface ProcOptions {
  cwd: string;
  env?: Record<string, string | undefined>;
  timeoutMs: number;
}

/** Resolves to `p`, or to `fallback` after `ms`, and never leaves a timer running. */
async function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((r) => {
    timer = setTimeout(() => r(fallback), ms);
  });
  const v = await Promise.race([p, late]);
  clearTimeout(timer);
  return v;
}

function killTree(pid: number): void {
  if (process.platform === 'win32') Bun.spawnSync(['taskkill', '/T', '/F', '/PID', String(pid)]);
}

/**
 * Reads a stream to the end as text. `new Response(stream).text()` keeps a large buffer per chunk on Windows,
 * so a child that writes many tiny pieces (pi, aider) grew the driver to many GB; a reader loop stays small.
 */
async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  const parts: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(dec.decode(value, { stream: true }));
  }
  parts.push(dec.decode());
  return parts.join('');
}

export async function runProcess(argv: string[], opts: ProcOptions): Promise<ProcResult> {
  const start = Date.now();
  const proc = Bun.spawn(argv, { cwd: opts.cwd, env: opts.env ?? process.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const out = readAll(proc.stdout);
  const err = readAll(proc.stderr);
  const finished = await within(proc.exited.then(() => true), opts.timeoutMs, false);
  if (!finished) {
    killTree(proc.pid);
    proc.kill('SIGKILL');
    await within(proc.exited.then(() => true), 5_000, false);
  }
  // Grandchildren can hold the pipes open after a kill; give up on the rest of the output after 5 s.
  const stdout = await within(out, 5_000, '');
  const stderr = await within(err, 5_000, '');
  return { code: finished ? proc.exitCode : null, timedOut: !finished, stdout, stderr, ms: Date.now() - start };
}
