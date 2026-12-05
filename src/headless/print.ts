import { HeadlessAsker } from '../ask/asker';
import type { ChatEvent } from '../runtime/chat';
import { buildSession, type SessionSetup } from '../session/build';
import { VERSION } from '../version';

export type OutputFormat = 'text' | 'json' | 'stream-json';

export interface PrintOptions {
  setup: SessionSetup;
  prompt: string;
  format: OutputFormat;
  /** --include-partial-messages: stream-json also prints the model's deltas. */
  partial?: boolean;
  out(s: string): void;
  err(s: string): void;
}

/** A chat event as a JSON line for stream-json and `--mode rpc`: `{t, ...}` becomes `{type, ...}`. */
export function wireEvent(e: ChatEvent): Record<string, unknown> {
  const { t, ...rest } = e;
  return { type: t, ...rest };
}

/**
 * `anu -p` on the chat engine: builds a session, sends one message and prints the answer as text, one JSON result
 * or a stream of JSON lines. Returns the exit code: 0 done, 2 an infrastructure error, else 1.
 */
export async function runPrint(o: PrintOptions): Promise<number> {
  const started = Date.now();
  const session = await buildSession(o.setup, new HeadlessAsker());
  const { runtime, mcp } = session;
  for (const w of session.warnings) o.err(w);
  const line = (v: unknown) => o.out(`${JSON.stringify(v)}\n`);
  let error = '';
  const off = runtime.subscribe((e) => {
    if (e.t === 'error') error = e.message;
    if (e.t === 'note' && o.format !== 'stream-json') o.err(e.text);
    if (o.format !== 'stream-json') return;
    if (e.t === 'delta' && !o.partial) return;
    line(wireEvent(e));
  });
  if (o.format === 'stream-json') {
    line({
      type: 'system',
      subtype: 'init',
      session_id: runtime.state().runId,
      model: runtime.state().model,
      cwd: o.setup.root,
      mcp_servers: (mcp?.servers() ?? []).map((s) => ({ name: s.name, status: s.status })),
      permission_mode: runtime.permissionMode() ?? 'auto',
      version: VERSION,
    });
  }
  let res = null;
  try {
    res = await runtime.prompt(o.prompt);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  off();
  const ok = res?.status === 'done';
  const code = ok ? 0 : res?.status === 'infra_error' || !res ? 2 : 1;
  const result = {
    type: 'result',
    subtype: ok ? 'success' : 'error',
    is_error: !ok,
    result: res?.summary ?? error,
    status: res?.status ?? 'error',
    verified: res?.verified ?? false,
    session_id: runtime.state().runId,
    duration_ms: Date.now() - started,
    num_turns: runtime.state().turns,
  };
  if (o.format === 'text') {
    if (res) o.out(`${res.summary}\n`);
    else o.err(`${error || 'No answer.'}\n`);
  } else line(result);
  await runtime.endSession('prompt_input_exit');
  await mcp?.close();
  return code;
}
