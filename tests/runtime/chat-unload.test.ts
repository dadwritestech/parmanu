import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import { ChatRuntime, type ChatEvent, type ChatOptions } from '../../src/runtime/chat';
import { FakeLLM, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

/** A router that reports `loaded` as loaded and records unloads; unloads answer `status`. */
function router(loaded: string[], status = 200) {
  const unloads: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/models/unload')) {
      const id = JSON.parse(String(init!.body)).model;
      unloads.push(id);
      if (status === 200) loaded.splice(loaded.indexOf(id), 1);
      return new Response('{}', { status });
    }
    const data = ['fake-model', 'other-model'].map((id) => ({ id, status: { value: loaded.includes(id) ? 'loaded' : 'unloaded' } }));
    return Response.json({ data });
  }) as unknown as typeof fetch;
  return { fetchFn, unloads };
}

function opts(fetchFn: typeof fetch, env: Record<string, string> = {}): ChatOptions {
  return {
    root: makeRepo(fixtureFiles('js-add')),
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0', ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-h-')), ...env },
    model: 'fake-model',
    baseUrl: 'http://router/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => new FakeLLM([say('a'), say('b')]),
    fetchFn,
  };
}

async function switchOnce(o: ChatOptions) {
  const rt = new ChatRuntime(o);
  const events: ChatEvent[] = [];
  rt.subscribe((e) => events.push(e));
  await rt.prompt('one');
  rt.setModel('other-model');
  const res = await rt.prompt('two');
  return { res, events };
}

describe('switching local models', () => {
  test('unloads the model the chat was using, and says so', async () => {
    const r = router(['fake-model']);
    const { res, events } = await switchOnce(opts(r.fetchFn));
    expect(r.unloads).toEqual(['fake-model']);
    expect(res).not.toBeNull();
    expect(events).toContainEqual({ t: 'note', text: 'Unloaded fake-model to make room for other-model.' });
  });

  test('leaves a model that is not loaded alone', async () => {
    const r = router([]);
    await switchOnce(opts(r.fetchFn));
    expect(r.unloads).toEqual([]);
  });

  test('a failed unload sends nothing and says why', async () => {
    const r = router(['fake-model'], 500);
    const { res, events } = await switchOnce(opts(r.fetchFn));
    expect(res).toBeNull();
    const err = events.find((e) => e.t === 'error') as Extract<ChatEvent, { t: 'error' }>;
    expect(err.message).toContain('fake-model is still loaded');
    expect(err.message).toContain('ANU_KEEP_LOADED=1');
  });

  test('ANU_KEEP_LOADED=1 keeps both', async () => {
    const r = router(['fake-model']);
    await switchOnce(opts(r.fetchFn, { ANU_KEEP_LOADED: '1' }));
    expect(r.unloads).toEqual([]);
  });
});

describe('unloadLocal', () => {
  test('posts to the router root beside /v1, then waits until the model has left', async () => {
    const { unloadLocal } = await import('../../src/models/local');
    const urls: string[] = [];
    let lists = 0;
    const fetchFn = (async (url: string) => {
      urls.push(url);
      if (url.endsWith('/models/unload')) return new Response('{}');
      lists++;
      return Response.json({ data: [{ id: 'm', status: { value: lists < 3 ? 'loaded' : 'unloaded' } }] });
    }) as unknown as typeof fetch;
    await unloadLocal('http://r:8080/v1', 'k', 'm', fetchFn, 5000, 1);
    expect(urls[0]).toBe('http://r:8080/models/unload');
    expect(lists).toBe(3);
  });

  test('a 404 at the root tries under /v1; a model that never leaves is an error', async () => {
    const { unloadLocal } = await import('../../src/models/local');
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      if (url === 'http://r/models/unload') return new Response('', { status: 404 });
      if (url.endsWith('/models/unload')) return new Response('{}');
      return Response.json({ data: [{ id: 'm', status: { value: 'loaded' } }] });
    }) as unknown as typeof fetch;
    await expect(unloadLocal('http://r/v1/', null, 'm', fetchFn, 20, 5)).rejects.toThrow('still loaded');
    expect(urls.slice(0, 2)).toEqual(['http://r/models/unload', 'http://r/v1/models/unload']);
  });
});

describe('a local server that wants a key', () => {
  test('a 401 says which variables parmanu reads the key from', async () => {
    const { InfraError } = await import('../../src/llm/client');
    const o = opts(router([]).fetchFn);
    o.makeLLM = () => ({
      chat: async () => {
        throw new InfraError('LLM request rejected: HTTP 401');
      },
    });
    const rt = new ChatRuntime(o);
    const events: ChatEvent[] = [];
    rt.subscribe((e) => events.push(e));
    await rt.prompt('hi');
    const text = JSON.stringify(events.filter((e) => e.t === 'done' || e.t === 'error'));
    expect(text).toContain('HTTP 401');
    expect(text).toContain('ANU_LLAMAFORGE_CONFIG');
    expect(text).toContain('ANU_API_KEY');
  });
});
