import { afterAll, describe, expect, test } from 'bun:test';
import { OpenAIClient } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';
import { listLocal } from '../../src/models/local';

const seen: Array<{ path: string; auth: string | null; extra: string | null }> = [];
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const u = new URL(req.url);
    seen.push({ path: u.pathname, auth: req.headers.get('authorization'), extra: req.headers.get('x-extra') });
    if (u.pathname === '/v1/models')
      return Response.json({ data: [{ id: 'b-model', status: { value: 'unloaded' } }, { id: 'a-model', status: { value: 'loaded' } }, { id: 'plain' }] });
    return Response.json({ choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  },
});
afterAll(() => server.stop(true));
const base = `http://127.0.0.1:${server.port}/v1`;

describe('local models', () => {
  test('lists ids with LlamaForge load status, loaded first then by id', async () => {
    expect(await listLocal(base, 'sk-test-123')).toEqual([
      { id: 'a-model', loaded: true },
      { id: 'b-model', loaded: false },
      { id: 'plain' },
    ]);
    expect(seen.at(-1)).toMatchObject({ path: '/v1/models', auth: 'Bearer sk-test-123' });
  });

  test('the OpenAI client sends extra headers when given', async () => {
    const c = new OpenAIClient({ baseUrl: base, profile: profileFor('m'), headers: { 'x-extra': 'yes' } });
    expect((await c.chat({ messages: [{ role: 'user', content: 'x' }] })).content).toBe('hi');
    expect(seen.at(-1)).toMatchObject({ path: '/v1/chat/completions', extra: 'yes', auth: null });
  });
});
