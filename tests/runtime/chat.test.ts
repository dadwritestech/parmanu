import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import type { LLM } from '../../src/llm/types';
import { type ChatEvent, ChatRuntime } from '../../src/runtime/chat';
import { FakeLLM, call, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

function runtime(llm: LLM, root = makeRepo(fixtureFiles('js-add'))) {
  const rt = new ChatRuntime({
    root,
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0' },
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => llm,
  });
  const events: ChatEvent[] = [];
  rt.subscribe((e) => events.push(e));
  return { rt, events, root };
}

describe('ChatRuntime', () => {
  test('two prompts share one session, and events arrive for both', async () => {
    const fake = new FakeLLM([say('hello'), call('read', { path: 'math.js' }), say('it subtracts')]);
    const { rt, events, root } = runtime(fake);
    expect((await rt.prompt('hi'))?.summary).toBe('hello');
    expect((await rt.prompt('what does add do?'))?.summary).toBe('it subtracts');
    expect(events.filter((e) => e.t === 'user').map((e) => (e as { text: string }).text)).toEqual(['hi', 'what does add do?']);
    expect(events.some((e) => e.t === 'assistant' && e.text === 'hello')).toBe(true);
    expect(events.some((e) => e.t === 'ledger' && e.r.t === 'tool_call' && e.r.name === 'read')).toBe(true);
    expect(events.filter((e) => e.t === 'done')).toHaveLength(2);
    expect(rt.state().turns).toBe(2);
    expect(fake.requests[1].messages.some((m) => m.role === 'assistant' && m.content === 'hello')).toBe(true);
    expect(existsSync(join(root, '.anu', 'runs', rt.state().runId, 'session.jsonl'))).toBe(true);
  });

  test('abort stops a running turn, and the next prompt continues', async () => {
    let n = 0;
    const llm: LLM = {
      chat: (req) =>
        n++ === 0
          ? new Promise((_, rej) => req.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
          : Promise.resolve({ content: 'back', toolCalls: [], parseFailures: 0, usage: { prompt: 1, completion: 1 } }),
    };
    const { rt } = runtime(llm);
    const p = rt.prompt('long job');
    while (n === 0) await Bun.sleep(10);
    expect(rt.busy).toBe(true);
    rt.abort();
    expect((await p)?.status).toBe('stopped');
    expect(rt.busy).toBe(false);
    expect((await rt.prompt('again'))?.summary).toBe('back');
  });

  test('newSession starts a fresh run id; resume picks an existing one', async () => {
    const { rt } = runtime(new FakeLLM([say('one'), say('two')]));
    await rt.prompt('first');
    const first = rt.state().runId;
    rt.newSession();
    expect(rt.state().runId).not.toBe(first);
    expect(rt.state().turns).toBe(0);
    rt.resume(first);
    expect(rt.state().runId).toBe(first);
    expect((await rt.prompt('more'))?.summary).toBe('two');
    expect(() => rt.resume('no-such-run')).toThrow(/no session/);
  });

  test('a prompt while busy is refused', async () => {
    const llm: LLM = { chat: (req) => new Promise((_, rej) => req.signal?.addEventListener('abort', () => rej(new Error('x')))) };
    const { rt } = runtime(llm);
    const p = rt.prompt('one');
    await Bun.sleep(50);
    await expect(rt.prompt('two')).rejects.toThrow(/already running/);
    rt.abort();
    await p;
  });
});
