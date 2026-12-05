import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import type { LLM } from '../../src/llm/types';
import type { Registry } from '../../src/models/registry';
import { ChatRuntime, type ChatOptions } from '../../src/runtime/chat';
import { FakeLLM, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

function opts(llm: LLM, over: Partial<ChatOptions> = {}): ChatOptions {
  return {
    root: makeRepo(fixtureFiles('js-add')),
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0', ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-h-')) },
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => llm,
    ...over,
  };
}

const ledger = (root: string, runId: string) =>
  readFileSync(join(root, '.anu', 'runs', runId, 'ledger.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

describe('ChatRuntime models and thinking', () => {
  test('the level starts at medium, or at the thinking option', () => {
    expect(new ChatRuntime(opts(new FakeLLM([]))).thinkingLevel()).toBe('medium');
    expect(new ChatRuntime(opts(new FakeLLM([]), { thinking: 'high' })).thinkingLevel()).toBe('high');
  });

  test('thinking off sends think:false and no budget; medium does not', async () => {
    const fake = new FakeLLM([say('a'), say('b')]);
    const rt = new ChatRuntime(opts(fake));
    rt.setThinking('off');
    await rt.prompt('one');
    expect(fake.requests[0]!.think).toBe(false);
    expect(fake.requests[0]!.thinkBudget).toBeUndefined();
    rt.setThinking('medium');
    await rt.prompt('two');
    expect(fake.requests[1]!.think).not.toBe(false);
  });

  test('a model change during a turn waits for the turn, then the next turn writes model_change', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    const llm: LLM = {
      chat: async () => {
        if (n++ === 0) await gate;
        return { content: 'ok', toolCalls: [], parseFailures: 0, usage: { prompt: 1, completion: 1 } };
      },
    };
    const o = opts(llm);
    const rt = new ChatRuntime(o);
    const p = rt.prompt('first');
    expect(rt.busy).toBe(true);
    rt.setModel('other-model');
    expect(rt.state().model).toBe('fake-model');
    release();
    await p;
    expect(rt.state().model).toBe('other-model');
    await rt.prompt('second');
    const mc = ledger(o.root, rt.state().runId).find((r) => r.t === 'model_change');
    expect(mc).toMatchObject({ from: 'fake-model', to: 'other-model', window: 32768 });
  });

  test('a provider model uses its own base url, key, cost and context window', async () => {
    const seen: Array<{ baseUrl: string; apiKey: string | undefined }> = [];
    const registry: Registry = {
      warnings: [],
      providers: {
        local: { baseUrl: 'http://ignored/v1', api: 'openai-completions', models: [] },
        acme: {
          baseUrl: 'http://acme.test/v1',
          api: 'openai-completions',
          apiKey: 'acme-key',
          models: [{ id: 'big', cost: { input: 3, output: 15 }, contextWindow: 50_000 }],
        },
      },
    };
    const o = opts(new FakeLLM([]), {
      model: 'acme/big',
      registry,
      makeLLM: (_p, baseUrl, apiKey) => {
        seen.push({ baseUrl, apiKey });
        return new FakeLLM([say('hi')]);
      },
    });
    const { ANU_CTX: _ctx, ...env } = o.env;
    const rt = new ChatRuntime({ ...o, env });
    expect(rt.costRates()).toEqual({ input: 3, output: 15 });
    await rt.prompt('hello');
    expect(seen).toEqual([{ baseUrl: 'http://acme.test/v1', apiKey: 'acme-key' }]);
    expect(ledger(o.root, rt.state().runId).find((r) => r.t === 'run_start')?.window).toBe(50_000);
  });

  test('a local model keeps the launch base url and key', async () => {
    const seen: string[] = [];
    const rt = new ChatRuntime(
      opts(new FakeLLM([]), {
        apiKey: 'launch-key',
        makeLLM: (_p, baseUrl, apiKey) => {
          seen.push(`${baseUrl} ${apiKey}`);
          return new FakeLLM([say('hi')]);
        },
      }),
    );
    expect(rt.costRates()).toBeUndefined();
    await rt.prompt('hello');
    expect(seen).toEqual(['http://127.0.0.1:9/v1 launch-key']);
  });

  test('takesImages follows the model entry; prompt sends images with the message', async () => {
    const png = { mime: 'image/png', data: 'iVBORw0K' };
    const registry: Registry = {
      warnings: [],
      providers: {
        local: { baseUrl: 'http://ignored/v1', api: 'openai-completions', models: [{ id: 'eyes', input: ['text', 'image'] }] },
      },
    };
    const fake = new FakeLLM([say('a cat')]);
    const rt = new ChatRuntime(opts(fake, { model: 'eyes', registry }));
    expect(rt.takesImages()).toBe(true);
    await rt.prompt('what is this?', 'what is this?', [png]);
    expect(fake.requests[0]!.messages[1]!.images).toEqual([png]);
    expect(new ChatRuntime(opts(new FakeLLM([]), { registry })).takesImages()).toBe(false);
  });
});
