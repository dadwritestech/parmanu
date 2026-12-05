import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ENV } from '../../src/config/settings';
import { runRpc } from '../../src/headless/rpc';
import type { LLM } from '../../src/llm/types';
import { FakeLLM, call, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

type Msg = Record<string, any>;

/** A client: feeds lines in and waits for messages out. */
function client(llm: LLM, extra: Record<string, unknown> = {}) {
  const root = makeRepo(fixtureFiles('js-add'));
  const home = mkdtempSync(join(tmpdir(), 'parmanu-rpc-'));
  const env = { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0', ANU_HOME: home, CLAUDE_CONFIG_DIR: join(home, 'claude') };
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  async function* lines() {
    while (true) {
      while (queue.length) yield queue.shift()!;
      if (ended) return;
      await new Promise<void>((r) => (wake = r));
    }
  }
  const msgs: Msg[] = [];
  let seen: (() => void) | null = null;
  const done = runRpc({
    setup: { root, env, model: 'fake-model', baseUrl: 'http://127.0.0.1:9/v1', apiKey: undefined, includeGlobal: false, wallMs: 60_000, makeLLM: () => llm, ...extra },
    lines: lines(),
    out: (s) => {
      for (const l of s.trim().split('\n')) msgs.push(JSON.parse(l));
      seen?.();
    },
    err: () => {},
  });
  return {
    root,
    msgs,
    done,
    send(v: Msg) {
      queue.push(JSON.stringify(v));
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    async waitFor(f: (m: Msg) => boolean): Promise<Msg> {
      while (true) {
        const m = msgs.find(f);
        if (m) return m;
        await new Promise<void>((r) => (seen = r));
      }
    },
  };
}

describe('--mode rpc', () => {
  test('ready, then a prompt streams events and answers with its result', async () => {
    const c = client(new FakeLLM([say('rpc answer')]));
    expect((await c.waitFor((m) => m.type === 'ready')).model).toBe('fake-model');
    c.send({ type: 'prompt', id: 1, text: 'hi' });
    const r = await c.waitFor((m) => m.type === 'response' && m.id === 1);
    expect(r).toMatchObject({ command: 'prompt', ok: true, result: { status: 'done', summary: 'rpc answer' } });
    expect(c.msgs.some((m) => m.type === 'event' && m.event.type === 'assistant')).toBe(true);
    c.send({ type: 'state', id: 2 });
    expect((await c.waitFor((m) => m.id === 2)).result).toMatchObject({ turns: 1, busy: false, mode: 'auto' });
    c.end();
    expect(await c.done).toBe(0);
  });

  test('a tool needing permission asks the client and runs on its answer', async () => {
    const fake = new FakeLLM([call('bash', { cmd: 'node -v' }), say('ran it')]);
    const c = client(fake, { permissionMode: 'default' });
    c.send({ type: 'prompt', id: 'p', text: 'run node -v' });
    const ask = await c.waitFor((m) => m.type === 'ask');
    expect(ask).toMatchObject({ kind: 'tool', request: { tool: 'Bash', detail: 'node -v' } });
    c.send({ type: 'answer', id: ask.id, answer: 'yes' });
    expect((await c.waitFor((m) => m.id === 'p')).result.summary).toBe('ran it');
    const out = fake.requests[1]!.messages.filter((m) => m.role === 'tool').at(-1)!.content;
    expect(String(out)).toMatch(/v\d+/);
    c.send({ type: 'close' });
    await c.done;
  });

  test('bad lines and unknown commands get error responses; set_mode changes the mode', async () => {
    const c = client(new FakeLLM([]), { permissionMode: 'default' });
    c.send({ type: 'nope', id: 1 });
    expect(await c.waitFor((m) => m.id === 1)).toMatchObject({ ok: false, error: 'unknown command nope' });
    c.send({ type: 'set_mode', id: 2, mode: 'plan' });
    expect((await c.waitFor((m) => m.id === 2)).ok).toBe(true);
    c.send({ type: 'set_mode', id: 3, mode: 'wild' });
    expect((await c.waitFor((m) => m.id === 3)).ok).toBe(false);
    c.send({ type: 'state', id: 4 });
    expect((await c.waitFor((m) => m.id === 4)).result.mode).toBe('plan');
    c.send({ type: 'close' });
    await c.done;
  });
});
