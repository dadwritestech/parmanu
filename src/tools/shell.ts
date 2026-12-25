import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nulToDevNull } from './devnull';
import { GROUP_FILE, groupOfCall, killTree, trackPid, untrackPid } from './procs';
import { withPython3 } from './python';

export interface ShellResult {
  code: number;
  output: string;
  timedOut: boolean;
}

const SECRET_VARS = new Set(['ANU_API_KEY', 'ANU_LLAMAFORGE_CONFIG']);

export function cleanEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !SECRET_VARS.has(k)) out[k] = v;
  return out;
}

/**
 * ANU_EXEC runs every command through a prefix, such as `docker exec -w /testbed <container>`, so the repository's
 * environment can live in a container while the files are edited on the host (a bind mount).
 */
export function execPrefix(env: Record<string, string | undefined> = process.env): string[] {
  const p = env.ANU_EXEC?.trim();
  return p ? p.split(/\s+/) : [];
}

/**
 * Behind a prefix the deadline is enforced on the far side with coreutils `timeout`: killing `docker exec` does not
 * stop the command in the container, and orphaned checks piled up and slowed every later one (M2, sympy-13878).
 * Without --foreground, `timeout` signals the whole process group, so grandchildren die too.
 */
const DEADLINE = 'command -v timeout >/dev/null && exec timeout -k 5 "$0" bash -c "$1"; exec bash -c "$1"';

/**
 * A check's exit code must be the test runner's, not that of a filter after it: `anu-test cpp 2>&1 | tail -5` exits
 * 0 when tests fail, and the harness accepted 4 heldout runs as done that were not (cpp/meetup, java/sgf-parsing...).
 * The probe runs in a subshell first because a shell without the option (old dash) would exit on `set -o pipefail`.
 */
export const pipefail = (cmd: string) => `(set -o pipefail) 2>/dev/null && set -o pipefail
${cmd}`;

/**
 * Makes Windows' bash end with an ordinary exit code when the command was killed. Git bash runs a lone last command in
 * its own place, and a command ended by signal 9 then ends with status 2304 (9 << 8); Bun keeps the low byte, 0. So a
 * hanging test under `timeout -s KILL` was recorded as a passing check: qwen3.8-27b lost a 30 minute hono run to it.
 * An EXIT trap keeps bash alive to report 137. A trailing `exit $?` would end up inside an unfinished heredoc.
 */
export const plainExit = (cmd: string) => (process.platform === 'win32' ? `trap 'exit $?' EXIT\n${cmd}` : cmd);

/** Commands longer than this run from a temp script file: Windows' CreateProcess limit is 32,767 characters. */
export const LONG_CMD = 8_000;

/** On Windows this needs Git Bash on PATH; set ANU_SHELL to point at another bash. */
export function shellArgv(cmd: string, env: Record<string, string | undefined> = process.env, timeoutMs?: number): string[] {
  const pre = execPrefix(env);
  if (pre.length && timeoutMs) return [...pre, 'bash', '-c', DEADLINE, String(Math.max(1, Math.ceil(timeoutMs / 1000))), cmd];
  if (pre.length) return [...pre, 'bash', '-c', cmd];
  const local = nulToDevNull(cmd);
  if (env.ANU_SHELL) return [env.ANU_SHELL, '-c', local];
  return process.platform === 'win32' ? ['bash', '-c', local] : ['sh', '-c', local];
}

/** How long to wait for more output once the shell itself has exited, and the most that wait may add up to. */
const QUIET_MS = 500;
const LINGER_MS = 2_000;

export const STILL_RUNNING =
  '[the command returned, but something it started is still running in the background; end it yourself when you no longer need it]';

/** Reads a stream to its end, keeping what has arrived so far readable. Goes on draining after the caller moves on. */
function drain(stream: ReadableStream<Uint8Array>): { text: () => string; last: () => number; done: Promise<void> } {
  const dec = new TextDecoder();
  let text = '';
  let last = Date.now();
  const done = (async () => {
    try {
      for await (const chunk of stream) {
        text += dec.decode(chunk, { stream: true });
        last = Date.now();
      }
      text += dec.decode();
    } catch {
      // the stream closed under a kill
    }
  })();
  return { text: () => text, last: () => last, done };
}

let calls = 0;

/**
 * host: run on this machine even when ANU_EXEC is set (git over the bind mount). Git there gets the same byte-exact
 * settings as the harness's own git calls, so both see the same index and line endings.
 */
export async function runShell(
  cmd: string,
  cwd: string,
  timeoutMs: number,
  opts: { host?: boolean; exec?: string } = {},
): Promise<ShellResult> {
  const env = opts.host
    ? { ...cleanEnv(), ANU_EXEC: '', GIT_CONFIG_PARAMETERS: "'core.autocrlf=false' 'core.safecrlf=false' 'core.quotepath=off'" }
    : opts.exec !== undefined
      ? { ...cleanEnv(), ANU_EXEC: opts.exec }
      : withPython3(cleanEnv());
  // Git bash records its msys PID so a child it leaves running can be found and killed when parmanu exits.
  const marked = process.platform === 'win32' && !execPrefix(env).length && !env.ANU_SHELL;
  if (marked) env.ANU_PGFILE = GROUP_FILE;
  const call = `call-${++calls}`;
  const body = execPrefix(env).length ? cmd : plainExit(cmd);
  const script = marked ? `echo "$$ ${call}" >>"$ANU_PGFILE" 2>/dev/null\n${body}` : body;
  let argv = shellArgv(script, env, timeoutMs);
  let scriptDir: string | undefined;
  // A model writing a whole file with one heredoc can pass the OS command-line limit (32,767 chars on Windows), and
  // Bun.spawn then throws ENAMETOOLONG and kills the agent. Run long commands from a script file instead. Behind an
  // ANU_EXEC prefix the file would not be visible inside the container, so those keep the argv form.
  if (script.length > LONG_CMD && !execPrefix(env).length) {
    scriptDir = mkdtempSync(join(tmpdir(), 'anu-cmd-'));
    const file = join(scriptDir, 'cmd.sh').replaceAll('\\', '/');
    writeFileSync(file, nulToDevNull(script));
    argv = [argv[0]!, file];
  }
  const cleanup = () => {
    if (scriptDir) rmSync(scriptDir, { recursive: true, force: true });
  };
  let p: ReturnType<typeof Bun.spawn<'ignore', 'pipe', 'pipe'>>;
  try {
    p = Bun.spawn(argv, { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  } catch (e) {
    cleanup();
    // Any spawn failure (missing cwd, missing shell, a limit) is the model's to see and fix, never a crash.
    return { code: 126, output: `could not start the command: ${(e as Error).message}`, timedOut: false };
  }
  void p.exited.finally(cleanup);
  trackPid(p.pid);
  void p.exited.then(() => untrackPid(p.pid));
  const out = drain(p.stdout);
  const err = drain(p.stderr);
  const closed = Promise.all([out.done, err.done]).then(() => 'closed' as const);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((r) => (timer = setTimeout(() => r('timeout'), timeoutMs)));
  const first = await Promise.race([p.exited, timeout]);
  clearTimeout(timer);
  if (first === 'timeout') {
    // The whole tree: p.kill() ended only the shell and left `sleep 30 & server &` children running.
    killTree(p.pid, marked ? groupOfCall(call) : undefined);
    // A killed shell can leave children holding the pipes open, so wait at most 2 s for partial output.
    await Promise.race([closed, Bun.sleep(LINGER_MS)]);
    return { code: 124, output: `${out.text()}${err.text()}\n[timed out after ${Math.round(timeoutMs / 1000)}s]`, timedOut: true };
  }
  // The shell is done. `python -m http.server 8888 &` inherits its pipes and never closes them, so waiting for the
  // end of the output held the tool for the full time limit (qwen3.5-9b lost 300 s of a 360 s run, twice).
  const exitedAt = Date.now();
  let open = true;
  void closed.then(() => (open = false));
  await Promise.race([closed, Bun.sleep(QUIET_MS)]);
  while (open && Date.now() - exitedAt < LINGER_MS && Date.now() - Math.max(out.last(), err.last()) < QUIET_MS) {
    await Promise.race([closed, Bun.sleep(50)]);
  }
  const text = out.text() + err.text();
  if (!open) return { code: first, output: text, timedOut: false };
  return { code: first, output: `${text}${text && !text.endsWith('\n') ? '\n' : ''}${STILL_RUNNING}`, timedOut: false };
}
