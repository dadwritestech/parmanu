import { expect, test } from 'bun:test';
import { ContextOverflowError, InfraError, OpenAIClient, parseContextOverflow } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';

const fetch400 = (body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status: 400 })) as unknown as typeof fetch;

test('a llama.cpp context-size 400 becomes ContextOverflowError carrying n_ctx', async () => {
  const c = new OpenAIClient({
    baseUrl: 'http://x/v1',
    profile: profileFor('qwen3.5-9b'),
    fetchFn: fetch400({
      error: {
        code: 400,
        message: 'the request exceeds the available context size, try increasing it',
        type: 'exceed_context_size_error',
        n_prompt_tokens: 33410,
        n_ctx: 32768,
      },
    }),
  });
  const err = await c.chat({ messages: [{ role: 'user', content: 'hi' }] }).catch((e) => e);
  expect(err).toBeInstanceOf(ContextOverflowError);
  expect(err).toBeInstanceOf(InfraError);
  expect(err.nCtx).toBe(32768);
  expect(err.promptTokens).toBe(33410);
});

test('other 400s stay plain InfraError with the server message attached', async () => {
  const c = new OpenAIClient({ baseUrl: 'http://x/v1', profile: profileFor('qwen3.5-9b'), fetchFn: fetch400({ error: { message: 'bad tool schema' } }) });
  const err = await c.chat({ messages: [{ role: 'user', content: 'hi' }] }).catch((e) => e);
  expect(err).toBeInstanceOf(InfraError);
  expect(err).not.toBeInstanceOf(ContextOverflowError);
  expect(err.message).toContain('HTTP 400');
  expect(err.message).toContain('bad tool schema');
});

test('parseContextOverflow reads common server phrasings', () => {
  expect(parseContextOverflow('{"error":{"message":"maximum context length is 8192 tokens"}}')).toEqual({ nCtx: 8192 });
  expect(parseContextOverflow('prompt is too long: context window exceeded')).toEqual({});
  expect(parseContextOverflow('invalid json in tool arguments')).toBeUndefined();
});
