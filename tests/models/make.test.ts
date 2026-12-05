import { describe, expect, test } from 'bun:test';
import { AnthropicClient } from '../../src/llm/anthropic';
import { OpenAIClient } from '../../src/llm/client';
import { costOf, formatCost } from '../../src/models/cost';
import { makeClient, profileForModel } from '../../src/models/make';

describe('makeClient', () => {
  test('picks the client by api and carries model overrides into the profile', () => {
    const p = profileForModel({ id: 'm', maxTokens: 1234, temperature: 0.2, toolMode: 'text', chatTemplateKwargs: { a: 1 } });
    expect(p).toMatchObject({ model: 'm', maxOutput: 1234, temperature: 0.2, toolMode: 'text', chatTemplateKwargs: { a: 1 } });
    expect(profileForModel({ id: 'qwen3.6-35b-a3b' }).timeoutMs).toBe(300_000);
    const o = makeClient({ baseUrl: 'http://h/v1', api: 'openai-completions', models: [] }, { id: 'm' }, 'k', p);
    expect(o).toBeInstanceOf(OpenAIClient);
    const a = makeClient({ baseUrl: 'https://api.anthropic.com/v1', api: 'anthropic-messages', models: [] }, { id: 'claude-x' }, 'k', profileForModel({ id: 'claude-x' }));
    expect(a).toBeInstanceOf(AnthropicClient);
  });
});

describe('cost', () => {
  test('per-million rates, cache reads at their own rate; free without a cost', () => {
    const cost = { input: 3, output: 15, cacheRead: 0.3 };
    expect(costOf({ prompt: 1_000_000, completion: 0 }, cost)).toBeCloseTo(3);
    expect(costOf({ prompt: 1_000_000, completion: 1_000_000, cacheHit: 1_000_000 }, cost)).toBeCloseTo(15.3);
    expect(costOf({ prompt: 1_000_000, completion: 0, cacheHit: 500_000 }, { input: 2, output: 0 })).toBeCloseTo(2);
    expect(costOf({ prompt: 5, completion: 5 }, undefined)).toBe(0);
    expect(formatCost(0)).toBe('$0.00');
    expect(formatCost(0.004)).toBe('<$0.01');
    expect(formatCost(1.234)).toBe('$1.23');
  });
});

describe('makeClient with cloud auth', () => {
  test('aws-sigv4 sends Bedrock requests (no credentials: it says so before any network call); azure-ad adds its fetch', async () => {
    const bedrock = makeClient(
      { baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', api: 'anthropic-messages', auth: 'aws-sigv4', region: 'us-east-1', models: [] },
      { id: 'anthropic.claude-sonnet-4-v1:0' },
      null,
      profileForModel({ id: 'anthropic.claude-sonnet-4-v1:0' }),
      { AWS_SHARED_CREDENTIALS_FILE: '/nonexistent/credentials' },
    );
    await expect(bedrock.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow('Bedrock: no AWS credentials');
    const fetchOf = (c: unknown) => (c as { o: { fetchFn?: unknown } }).o.fetchFn;
    const azure = makeClient({ baseUrl: 'https://r.openai.azure.com/openai/v1', api: 'openai-completions', auth: 'azure-ad', models: [] }, { id: 'gpt-4.1' }, null, profileForModel({ id: 'gpt-4.1' }));
    expect(fetchOf(azure)).toBeFunction();
    const plain = makeClient({ baseUrl: 'http://h/v1', api: 'openai-completions', models: [] }, { id: 'm' }, 'k', profileForModel({ id: 'm' }));
    expect(fetchOf(plain)).toBeUndefined();
  });
});
