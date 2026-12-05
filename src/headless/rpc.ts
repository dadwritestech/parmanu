import type { Asker, ToolAnswer, ToolRequest } from '../ask/asker';
import type { PlanAnswer } from '../perm/plan-tool';
import { isMode, type Mode } from '../perm/policy';
import type { AskAnswer, AskTrigger } from '../signals/types';
import { buildSession, type SessionSetup } from '../session/build';
import { wireEvent } from './print';

export interface RpcOptions {
  setup: SessionSetup;
  /** JSON lines from the client (stdin). */
  lines: AsyncIterable<string>;
  /** Writes JSON lines to the client (stdout). */
  out(s: string): void;
  err(s: string): void;
}

type Send = (v: Record<string, unknown>) => void;

/** Sends each question to the client as `{type:"ask"}` and waits for its `{type:"answer"}`. */
export class RpcAsker implements Asker {
  private next = 0;
  private waiting = new Map<string, (answer: unknown) => void>();

  constructor(private send: Send) {}

  private question(kind: string, body: Record<string, unknown>): Promise<unknown> {
    const id = `q${++this.next}`;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.send({ type: 'ask', id, kind, ...body });
    });
  }

  /** An answer from the client; false when no question has that id. */
  answer(id: string, answer: unknown): boolean {
    const resolve = this.waiting.get(id);
    if (!resolve) return false;
    this.waiting.delete(id);
    resolve(answer);
    return true;
  }

  /** Closing: every open question gets no answer (a refusal, or the default). */
  cancelAll(): void {
    for (const resolve of this.waiting.values()) resolve(null);
    this.waiting.clear();
  }

  async ask(t: AskTrigger): Promise<AskAnswer> {
    const a = await this.question('ask', { trigger: t });
    const text = typeof a === 'string' && a ? a : t.default;
    return { text, ...(t.options.includes(text) ? { choice: text } : {}), auto: false };
  }

  async approveDestructive(cmd: string): Promise<boolean> {
    return (await this.question('destructive', { cmd })) === true;
  }

  async approveTool(r: ToolRequest): Promise<ToolAnswer> {
    const a = await this.question('tool', { request: r });
    if (a === 'yes' || a === 'always') return a;
    const no = a && typeof a === 'object' && typeof (a as { no?: unknown }).no === 'string' ? (a as { no: string }).no : '';
    return { no };
  }

  async approvePlan(plan: string, back: Mode): Promise<PlanAnswer> {
    const a = (await this.question('plan', { plan, back })) as { go?: string; keep?: string } | null;
    if (a && typeof a.go === 'string' && isMode(a.go)) return { go: a.go };
    return { keep: a && typeof a.keep === 'string' ? a.keep : '' };
  }
}

/**
 * `anu --mode rpc`: a chat session driven by JSON lines. Commands (each may carry an `id`, echoed in its response):
 * prompt {text}, steer {text}, follow_up {text}, abort, state, set_model {model}, set_mode {mode}, new_session,
 * answer {id, answer}, close. Out go `{type:"event", event}`, `{type:"response", id, command, ok, result|error}` and
 * `{type:"ask", id, kind, ...}`. A prompt's response comes when its turn ends. The session ends on close or end of input.
 */
export async function runRpc(o: RpcOptions): Promise<number> {
  const send: Send = (v) => o.out(`${JSON.stringify(v)}\n`);
  const asker = new RpcAsker(send);
  const session = await buildSession(o.setup, asker);
  const { runtime, mcp } = session;
  for (const w of session.warnings) o.err(w);
  // A turn that ends with no answer reports the error event it emitted.
  let lastError = '';
  const off = runtime.subscribe((e) => {
    if (e.t === 'error') lastError = e.message;
    send({ type: 'event', event: wireEvent(e) });
  });
  const pending = new Set<Promise<void>>();
  const respond = (id: unknown, command: string, r: { result?: unknown; error?: string }) =>
    send({ type: 'response', ...(id === undefined ? {} : { id }), command, ok: r.error === undefined, ...r });
  send({ type: 'ready', session_id: runtime.state().runId, model: runtime.state().model });
  for await (const raw of o.lines) {
    const text = raw.trim();
    if (!text) continue;
    let c: Record<string, unknown>;
    try {
      c = JSON.parse(text);
    } catch {
      respond(undefined, 'parse', { error: `not JSON: ${text.slice(0, 80)}` });
      continue;
    }
    const cmd = String(c.type ?? '');
    const id = c.id;
    const str = (k: string) => (typeof c[k] === 'string' ? (c[k] as string) : '');
    try {
      if (cmd === 'close') {
        asker.cancelAll();
        runtime.abort();
        break;
      }
      if (cmd === 'prompt') {
        lastError = '';
        const p = runtime
          .prompt(str('text'))
          .then(
            (res) => respond(id, cmd, res ? { result: res } : { error: lastError || 'the turn ended with no answer' }),
            (e) => respond(id, cmd, { error: e instanceof Error ? e.message : String(e) }),
          )
          .finally(() => pending.delete(p));
        pending.add(p);
        continue;
      }
      if (cmd === 'steer') runtime.steer(str('text'));
      else if (cmd === 'follow_up') runtime.followUp(str('text'));
      else if (cmd === 'abort') runtime.abort();
      else if (cmd === 'state') {
        respond(id, cmd, { result: { ...runtime.state(), mode: runtime.permissionMode() ?? 'auto', queue: runtime.queued() } });
        continue;
      } else if (cmd === 'set_model') runtime.setModel(str('model'));
      else if (cmd === 'set_mode') {
        const m = str('mode');
        if (!isMode(m)) throw new Error(`no mode ${m}`);
        runtime.setMode(m);
      } else if (cmd === 'new_session') runtime.newSession();
      else if (cmd === 'answer') {
        if (!asker.answer(str('id'), c.answer)) throw new Error(`no question ${str('id')}`);
        continue;
      } else throw new Error(`unknown command ${cmd || '(none)'}`);
      respond(id, cmd, { result: null });
    } catch (e) {
      respond(id, cmd, { error: e instanceof Error ? e.message : String(e) });
    }
  }
  await Promise.all([...pending]);
  off();
  await runtime.endSession('prompt_input_exit');
  runtime.close();
  await mcp?.close();
  return 0;
}
