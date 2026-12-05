import { describe, expect, test } from 'bun:test';
import { OpenAIClient } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';

const sse = (events: unknown[]) =>
  new Response(`${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });

describe('streaming', () => {
  test('a streamed reply gives the same result and reports each piece of text', async () => {
    let sent: any;
    const fetchFn = (async (_u: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return sse([
        { choices: [{ delta: { reasoning_content: 'hmm' } }] },
        { choices: [{ delta: { content: 'Let me ' } }] },
        { choices: [{ delta: { content: 'read.' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: '{"pa' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.js"}' } }] }, finish_reason: 'tool_calls' }] },
        { choices: [], usage: { prompt_tokens: 12, completion_tokens: 7 } },
      ]);
    }) as unknown as typeof fetch;
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('fake-model'), fetchFn });
    const deltas: Array<Record<string, string>> = [];
    c.onDelta = (d) => deltas.push(d);
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 100 });
    expect(sent.stream).toBe(true);
    expect(sent.stream_options).toEqual({ include_usage: true });
    expect(r.content).toBe('Let me read.');
    expect(r.toolCalls).toEqual([{ id: 'c1', name: 'read', args: { path: 'a.js' } }]);
    expect(r.usage).toEqual({ prompt: 12, completion: 7 });
    expect(deltas).toEqual([
      { reasoning: 'hmm' },
      { content: 'Let me ' },
      { content: 'read.' },
      { tool: 'read', toolArgs: '{"pa' },
      { tool: 'read', toolArgs: 'th":"a.js"}' },
    ]);
  });

  test('a cut-off streamed reply is truncated, like a non-streamed one', async () => {
    const fetchFn = (async () => sse([{ choices: [{ delta: { content: 'abc' }, finish_reason: 'length' }] }])) as unknown as typeof fetch;
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('fake-model'), fetchFn });
    c.onDelta = () => {};
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 100 });
    expect(r.truncated).toBe(true);
    expect(r.content).toBe('abc');
  });

  test('without onDelta the request does not ask to stream', async () => {
    let sent: any;
    const fetchFn = (async (_u: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    }) as unknown as typeof fetch;
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('fake-model'), fetchFn });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 100 });
    expect(sent.stream).toBeUndefined();
    expect(r.content).toBe('ok');
  });
});
