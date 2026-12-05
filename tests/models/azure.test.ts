import { describe, expect, test } from 'bun:test';
import { OpenAIClient } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';
import { AZURE_SCOPE, azureFetch, azureToken } from '../../src/models/azure';

describe('azureToken', () => {
  test('AZURE_OPENAI_AD_TOKEN as it is', async () => {
    expect(await azureToken({ env: { AZURE_OPENAI_AD_TOKEN: 'static' } })()).toBe('static');
  });

  test('the client-secret flow, kept until a minute before it expires', async () => {
    const bodies: string[] = [];
    const urls: string[] = [];
    let t = 0;
    const fetchFn = (async (url: string, init: RequestInit) => {
      urls.push(url);
      bodies.push(String(init.body));
      return Response.json({ access_token: `tok${bodies.length}`, expires_in: 3600 });
    }) as unknown as typeof fetch;
    const env = { AZURE_TENANT_ID: 'tid', AZURE_CLIENT_ID: 'cid', AZURE_CLIENT_SECRET: 'sec' };
    const get = azureToken({ env, fetchFn, now: () => t });
    expect(await get()).toBe('tok1');
    t = 3_539_000;
    expect(await get()).toBe('tok1');
    t = 3_540_000;
    expect(await get()).toBe('tok2');
    expect(urls[0]).toBe('https://login.microsoftonline.com/tid/oauth2/v2.0/token');
    const form = new URLSearchParams(bodies[0]);
    expect([form.get('grant_type'), form.get('client_id'), form.get('client_secret'), form.get('scope')]).toEqual(['client_credentials', 'cid', 'sec', AZURE_SCOPE]);
  });

  test('az account get-access-token, and what it says when there is no way to get one', async () => {
    const cmds: string[] = [];
    const run = (cmd: string) => (cmds.push(cmd), { code: 0, out: JSON.stringify({ accessToken: 'from-az', expires_on: 2_000_000_000 }) });
    expect(await azureToken({ env: {}, run })()).toBe('from-az');
    expect(cmds).toEqual(['az account get-access-token --resource https://cognitiveservices.azure.com --output json']);
    const none = azureToken({ env: {}, run: () => ({ code: 1, out: '' }) });
    await expect(none()).rejects.toThrow('Azure AD: no token. Run az login');
    const denied = azureToken({
      env: { AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's' },
      fetchFn: (async () => Response.json({ error: 'invalid_client' }, { status: 401 })) as unknown as typeof fetch,
    });
    await expect(denied()).rejects.toThrow('Azure AD: the token request failed (HTTP 401, invalid_client)');
  });
});

describe('azureFetch', () => {
  test('the OpenAI client sends the token as a bearer and no key', async () => {
    const seen: Array<Record<string, string>> = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      seen.push(init.headers as Record<string, string>);
      return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    }) as unknown as typeof fetch;
    const c = new OpenAIClient({
      baseUrl: 'https://res.openai.azure.com/openai/v1',
      profile: profileFor('gpt-4.1'),
      fetchFn: azureFetch({ env: { AZURE_OPENAI_AD_TOKEN: 'ad' }, fetchFn }),
    });
    const r = await c.chat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(r.content).toBe('ok');
    expect(seen[0]!.authorization).toBe('Bearer ad');
    expect(seen[0]!['content-type']).toBe('application/json');
  });
});
