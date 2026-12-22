import { expect, test } from 'bun:test';
import { AnthropicClient } from '../../src/llm/anthropic';
import { OpenAIClient } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';

// Bun's fetch gives up on a response after 300 s of silence unless told `timeout: false`. A non-streamed reasoning reply
// sends nothing until it is done: Qwen4-35B pixel, pomodoro and sorting each died at 300.8 s with TimeoutError, inside a
// 15-minute wall. The AbortSignal carries the real limit, so Bun's own one must be off.
function capture(inits: any[], body: unknown) {
  return (async (_url: string, init: any) => {
    inits.push(init);
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
}

test('the OpenAI client turns off Bun\'s 300 s fetch timeout', async () => {
  const inits: any[] = [];
  const c = new OpenAIClient({
    baseUrl: 'http://x/v1',
    profile: profileFor('qwen4-35b-a3b'),
    fetchFn: capture(inits, { choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
  });
  await c.chat({ messages: [{ role: 'user', content: 'hi' }], tools: [] });
  expect(inits[0].timeout).toBe(false);
});

test('the Anthropic client turns off Bun\'s 300 s fetch timeout', async () => {
  const inits: any[] = [];
  const c = new AnthropicClient({
    baseUrl: 'http://x/v1',
    model: 'claude-haiku-4-5',
    fetchFn: capture(inits, { content: [{ type: 'text', text: 'x' }], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: 'end_turn' }),
  } as any);
  await c.chat({ messages: [{ role: 'user', content: 'hi' }], tools: [] });
  expect(inits[0].timeout).toBe(false);
});
