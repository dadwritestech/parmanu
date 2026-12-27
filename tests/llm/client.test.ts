import { describe, expect, test } from 'bun:test';
import { InfraError, OpenAIClient } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';
import type { ToolSchema } from '../../src/llm/types';

type Seen = { url: string; body: any; headers: any };

function fakeFetch(responses: Array<{ status: number; body?: unknown }>, seen: Seen[] = []) {
  return (async (url: string, init: RequestInit) => {
    seen.push({ url, body: JSON.parse(String(init.body)), headers: init.headers });
    const r = responses.shift()!;
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
  }) as unknown as typeof fetch;
}

const ok = (message: unknown) => ({
  status: 200,
  body: { choices: [{ message }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
});

const READ: ToolSchema = { name: 'read', description: 'read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } };

describe('OpenAIClient', () => {
  test('parses native tool calls and sends tools', async () => {
    const seen: Seen[] = [];
    const c = new OpenAIClient({
      baseUrl: 'http://x/v1/',
      profile: profileFor('qwen3.5-9b'),
      fetchFn: fakeFetch([ok({ content: '', tool_calls: [{ id: 't1', function: { name: 'read', arguments: '{"path":"a.py"}' } }] })], seen),
    });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }], tools: [READ] });
    expect(seen[0].url).toBe('http://x/v1/chat/completions');
    expect(seen[0].body.tools[0].function.name).toBe('read');
    expect(r.toolCalls).toEqual([{ id: 't1', name: 'read', args: { path: 'a.py' } }]);
    expect(r.usage).toEqual({ prompt: 3, completion: 2 });
  });

  test('falls back to parsing tool calls from text', async () => {
    const c = new OpenAIClient({
      baseUrl: 'http://x/v1',
      profile: profileFor('qwen3.5-9b'),
      fetchFn: fakeFetch([ok({ content: '<tool_call>{"name":"read","arguments":{"path":"b"}}</tool_call>' })]),
    });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }], tools: [READ] });
    expect(r.toolCalls.map((t) => t.name)).toEqual(['read']);
  });

  test('sends chat_template_kwargs for gemma', async () => {
    const seen: Seen[] = [];
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('gemma-4-12b'), fetchFn: fakeFetch([ok({ content: 'x' })], seen) });
    await c.chat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(seen[0].body.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  test('retries a 503 once, then succeeds', async () => {
    const c = new OpenAIClient({
      baseUrl: 'http://x/v1',
      profile: profileFor('qwen3.5-9b'),
      backoffMs: 1,
      fetchFn: fakeFetch([{ status: 503 }, ok({ content: 'ready' })]),
    });
    expect((await c.chat({ messages: [{ role: 'user', content: 'hi' }] })).content).toBe('ready');
  });

  test('a request that runs out the caller time limit is not sent again', async () => {
    let attempts = 0;
    const hang = (async () => {
      attempts++;
      throw new DOMException('The operation timed out.', 'TimeoutError');
    }) as unknown as typeof fetch;
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen3.5-9b'), backoffMs: 1, fetchFn: hang });
    const err = await c.chat({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 50 }).catch((e) => e);
    expect(err).toBeInstanceOf(InfraError);
    expect(String(err.message)).toContain('TimeoutError');
    expect(attempts).toBe(1);
  });

  test('401 throws InfraError immediately and never leaks the key', async () => {
    const c = new OpenAIClient({
      baseUrl: 'http://x/v1',
      apiKey: 'sekrit',
      profile: profileFor('qwen3.5-9b'),
      backoffMs: 1,
      fetchFn: fakeFetch([{ status: 401 }, ok({ content: 'never' })]),
    });
    const err = await c.chat({ messages: [{ role: 'user', content: 'hi' }] }).catch((e) => e);
    expect(err).toBeInstanceOf(InfraError);
    expect(String(err.message)).not.toContain('sekrit');
  });

  test('counts malformed native arguments as parse failures', async () => {
    const c = new OpenAIClient({
      baseUrl: 'http://x/v1',
      profile: profileFor('qwen3.5-9b'),
      fetchFn: fakeFetch([ok({ content: '', tool_calls: [{ id: 't', function: { name: 'read', arguments: '{bad' } }] })]),
    });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }], tools: [READ] });
    expect(r.parseFailures).toBe(1);
    expect(r.toolCalls).toEqual([]);
  });

  test('a reply cut off at the token limit with no tool call is retried with double the limit, and the limit stays raised', async () => {
    const seen: Seen[] = [];
    const cut = { status: 200, body: { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { prompt_tokens: 5, completion_tokens: 8192 } } };
    const c = new OpenAIClient({
      baseUrl: 'http://x/v1',
      profile: profileFor('qwen3.8-27b'),
      fetchFn: fakeFetch([cut, ok({ content: '', tool_calls: [{ id: 't', function: { name: 'read', arguments: '{}' } }] }), ok({ content: 'x' })], seen),
    });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }], tools: [READ] });
    expect(seen.map((s) => s.body.max_tokens)).toEqual([8192, 16384]);
    expect(r.toolCalls.map((t) => t.name)).toEqual(['read']);
    expect(r.truncated).toBe(false);
    // Both attempts count toward usage.
    expect(r.usage).toEqual({ prompt: 8, completion: 8194 });
    await c.chat({ messages: [{ role: 'user', content: 'again' }] });
    expect(seen[2].body.max_tokens).toBe(16384);
  });

  test('stops raising the limit at the ceiling and reports the reply as truncated', async () => {
    const seen: Seen[] = [];
    const cut = () => ({ status: 200, body: { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: {} } });
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen3.8-27b'), fetchFn: fakeFetch([cut(), cut()], seen) });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(seen.map((s) => s.body.max_tokens)).toEqual([8192, 16384]);
    expect(r.truncated).toBe(true);
  });

  test('an explicit maxTokens is honoured and never raised', async () => {
    const seen: Seen[] = [];
    const cut = { status: 200, body: { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: {} } };
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen3.8-27b'), fetchFn: fakeFetch([cut], seen) });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 200 });
    expect(seen.map((s) => s.body.max_tokens)).toEqual([200]);
    expect(r.truncated).toBe(true);
  });

  test('think: false turns thinking off for that request', async () => {
    const seen: Seen[] = [];
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen3.8-27b'), fetchFn: fakeFetch([ok({ content: 'a' }), ok({ content: 'b' })], seen) });
    await c.chat({ messages: [{ role: 'user', content: 'hi' }], think: false });
    await c.chat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(seen[0].body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(seen[1].body.chat_template_kwargs).toEqual({ reasoning_effort: 'medium' });
  });

  test('think: true turns thinking on for that request, over a server started with reasoning off', async () => {
    const seen: Seen[] = [];
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen3.5-9b'), fetchFn: fakeFetch([ok({ content: 'a' })], seen) });
    await c.chat({ messages: [{ role: 'user', content: 'hi' }], think: true, thinkBudget: 2048 });
    expect(seen[0].body.chat_template_kwargs).toEqual({ enable_thinking: true });
    expect(seen[0].body.thinking_budget_tokens).toBe(2048);
  });

  // Qwen4's template refuses enable_thinking when the server was started with a different reasoning effort.
  test.each([
    [false, 'xhigh', 'off'],
    [true, 'off', 'high'],
  ])('think: %p over a server that fixes the effort at %s sends the matching effort', async (think, served, sent) => {
    const seen: Seen[] = [];
    const conflict = { status: 500, body: { error: { code: 500, message: `Jinja Exception: Conflicting thinking settings: enable_thinking=${think} with reasoning_effort=${served}.` } } };
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen4-35b'), retries: 0, fetchFn: fakeFetch([conflict, ok({ content: 'a' }), ok({ content: 'b' }), ok({ content: 'c' }), ok({ content: 'd' })], seen) });
    const msg = { messages: [{ role: 'user' as const, content: 'hi' }] };
    expect((await c.chat({ ...msg, think })).content).toBe('a');
    expect(seen[0].body.chat_template_kwargs).toEqual({ enable_thinking: think });
    expect(seen[1].body.chat_template_kwargs).toEqual({ enable_thinking: think, reasoning_effort: sent });
    // Remembered for later requests, and left out where thinking is not set.
    await c.chat({ ...msg, think });
    expect(seen[2].body.chat_template_kwargs).toEqual({ enable_thinking: think, reasoning_effort: sent });
    await c.chat(msg);
    expect(seen[3].body.chat_template_kwargs).toBeUndefined();
    // The other setting never clashed, so the user's own effort stays in force for it.
    await c.chat({ ...msg, think: !think });
    expect(seen[4].body.chat_template_kwargs).toEqual({ enable_thinking: !think });
  });

  test('a server error says what the server said', async () => {
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('m'), retries: 0, fetchFn: fakeFetch([{ status: 500, body: { error: { message: 'template broke' } } }]) });
    await expect(c.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow('template broke');
  });

  test('caps thinking per turn with the profile budget, but not when thinking is off', async () => {
    const seen: Seen[] = [];
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen3.8-27b'), fetchFn: fakeFetch([ok({ content: 'a' }), ok({ content: 'b' })], seen) });
    await c.chat({ messages: [{ role: 'user', content: 'hi' }] });
    await c.chat({ messages: [{ role: 'user', content: 'hi' }], think: false });
    expect(seen[0].body.thinking_budget_tokens).toBe(3072);
    expect(seen[0].body.reasoning_budget_message).toContain('act');
    expect(seen[1].body.thinking_budget_tokens).toBeUndefined();
    const unlimited = new OpenAIClient({ baseUrl: 'http://x/v1', profile: { ...profileFor('m'), thinkBudget: -1 }, fetchFn: fakeFetch([ok({ content: 'c' })], seen) });
    await unlimited.chat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(seen[2].body.thinking_budget_tokens).toBeUndefined();
  });

  test('text tool mode documents tools in the system prompt and maps tool results to user turns', async () => {
    const seen: Seen[] = [];
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: { ...profileFor('m'), toolMode: 'text' }, fetchFn: fakeFetch([ok({ content: 'x' })], seen) });
    await c.chat({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'read', args: { path: 'p' } }] },
        { role: 'tool', content: 'file text', toolCallId: 'a' },
      ],
      tools: [READ],
    });
    const body = seen[0].body;
    expect(body.tools).toBeUndefined();
    expect(body.messages[0].content).toContain('<tool_call>');
    expect(body.messages[2]).toEqual({ role: 'user', content: 'Tool result:\nfile text' });
  });

  test('a request can replace the end-of-thinking message', async () => {
    const seen: Seen[] = [];
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen3.8-27b'), fetchFn: fakeFetch([ok({ content: 'a' })], seen) });
    await c.chat({ messages: [{ role: 'user', content: 'hi' }], budgetMessage: 'write the files' });
    expect(seen[0].body.reasoning_budget_message).toBe('write the files');
  });

  test('drops tool calls from a reply cut off at the output limit', async () => {
    const cut = {
      status: 200,
      body: { choices: [{ message: { content: '', tool_calls: [{ id: 't', function: { name: 'read', arguments: '{"path":"a"}' } }] }, finish_reason: 'length' }], usage: {} },
    };
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('m'), fetchFn: fakeFetch([cut]) });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 });
    expect(r.toolCalls).toEqual([]);
    expect(r.truncated).toBe(true);
  });

  test('recovers a tool call written inside the thinking block', async () => {
    const msg = { content: '', reasoning_content: 'plan\n<tool_call>{"name": "read", "arguments": {"path": "b"}}</tool_call>' };
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('m'), fetchFn: fakeFetch([ok(msg)]) });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(r.toolCalls.map((t) => [t.name, t.args])).toEqual([['read', { path: 'b' }]]);
  });

  test('reports prefix-cache hits from server timings', async () => {
    const res = { status: 200, body: { choices: [{ message: { content: 'x' } }], usage: {}, timings: { cache_n: 900, prompt_n: 100 } } };
    const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('m'), fetchFn: fakeFetch([res]) });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(r.cache).toEqual({ hit: 900, prompt: 1000 });
  });

  test('a user message with images is sent as text and image_url parts; others stay plain strings', async () => {
    const seen: Seen[] = [];
    const msgs = [
      { role: 'user' as const, content: 'what is this?', images: [{ mime: 'image/png', data: 'iVBORw0K' }] },
      { role: 'assistant' as const, content: 'a cat' },
      { role: 'user' as const, content: 'thanks' },
    ];
    for (const toolMode of ['native', 'text'] as const) {
      const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: { ...profileFor('m'), toolMode }, fetchFn: fakeFetch([ok({ content: 'x' })], seen) });
      await c.chat({ messages: msgs });
      expect(seen.at(-1)!.body.messages).toEqual([
        { role: 'user', content: [{ type: 'text', text: 'what is this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0K' } }] },
        { role: 'assistant', content: 'a cat' },
        { role: 'user', content: 'thanks' },
      ]);
    }
  });
});

test('the thinking level goes with every thinking request, follows the request, and is left out when thinking is off', async () => {
  const seen: Seen[] = [];
  const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen3.8-27b'), fetchFn: fakeFetch([ok({ content: 'a' }), ok({ content: 'b' }), ok({ content: 'c' })], seen) });
  const msg = { messages: [{ role: 'user' as const, content: 'hi' }] };
  await c.chat(msg);
  await c.chat({ ...msg, effort: 'xhigh' });
  await c.chat({ ...msg, think: false, effort: 'xhigh' });
  expect(seen.map((s) => s.body.chat_template_kwargs)).toEqual([{ reasoning_effort: 'medium' }, { reasoning_effort: 'xhigh' }, { enable_thinking: false }]);
});

test('a model with no level of its own is never sent one', async () => {
  const seen: Seen[] = [];
  const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen3.5-9b'), fetchFn: fakeFetch([ok({ content: 'a' })], seen) });
  await c.chat({ messages: [{ role: 'user', content: 'hi' }], effort: 'low' });
  expect(seen[0].body.chat_template_kwargs).toBeUndefined();
});
