import { describe, expect, test } from 'bun:test';
import { AnthropicClient } from '../../src/llm/anthropic';
import { awsEvents, bedrockFetch } from '../../src/models/bedrock';

/** One event-stream frame with string headers; the CRCs are left zero (the reader does not check them). */
function frame(headers: Record<string, string>, payload: string): Uint8Array {
  const enc = new TextEncoder();
  const hs = Object.entries(headers).map(([k, v]) => {
    const name = enc.encode(k);
    const val = enc.encode(v);
    const b = new Uint8Array(1 + name.length + 1 + 2 + val.length);
    b[0] = name.length;
    b.set(name, 1);
    b[1 + name.length] = 7;
    new DataView(b.buffer).setUint16(2 + name.length, val.length);
    b.set(val, 4 + name.length);
    return b;
  });
  const hlen = hs.reduce((n, b) => n + b.length, 0);
  const body = enc.encode(payload);
  const out = new Uint8Array(16 + hlen + body.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, out.length);
  v.setUint32(4, hlen);
  let at = 12;
  for (const b of hs) {
    out.set(b, at);
    at += b.length;
  }
  out.set(body, at);
  return out;
}

const chunk = (event: unknown) =>
  frame({ ':event-type': 'chunk', ':message-type': 'event' }, JSON.stringify({ bytes: Buffer.from(JSON.stringify(event)).toString('base64') }));

async function* split(bytes: Uint8Array, size: number) {
  for (let i = 0; i < bytes.length; i += size) yield bytes.slice(i, i + size);
}

const env = { AWS_ACCESS_KEY_ID: 'AKID', AWS_SECRET_ACCESS_KEY: 'secret' };
const now = () => new Date('2026-12-01T00:00:00Z');

function fake(res: () => Response) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return res();
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

const client = (fetchFn: typeof fetch, e: Record<string, string> = env) =>
  new AnthropicClient({
    baseUrl: 'https://bedrock-runtime.eu-west-1.amazonaws.com',
    model: 'anthropic.claude-sonnet-4-v1:0',
    maxOutput: 100,
    fetchFn: bedrockFetch({ region: 'eu-west-1', env: e, fetchFn, now }),
    retries: 0,
  });

describe('awsEvents', () => {
  test('reads frames split across chunks', async () => {
    const bytes = new Uint8Array([...frame({ a: '1' }, 'one'), ...frame({ b: '2' }, 'two')]);
    const got: string[] = [];
    for await (const e of awsEvents(split(bytes, 7))) got.push(`${JSON.stringify(e.headers)} ${new TextDecoder().decode(e.payload)}`);
    expect(got).toEqual(['{"a":"1"} one', '{"b":"2"} two']);
  });
});

describe('bedrockFetch', () => {
  test('InvokeModel: the model moves to the URL, the body gets anthropic_version, the request is signed', async () => {
    const { calls, fetchFn } = fake(() => Response.json({ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 1 } }));
    const r = await client(fetchFn).chat({ messages: [{ role: 'user', content: 'hello' }] });
    expect(r.content).toBe('hi');
    expect(calls[0]!.url).toBe('https://bedrock-runtime.eu-west-1.amazonaws.com/model/anthropic.claude-sonnet-4-v1%3A0/invoke');
    expect(calls[0]!.body.anthropic_version).toBe('bedrock-2023-05-31');
    expect(calls[0]!.body.model).toBeUndefined();
    expect(calls[0]!.headers.authorization).toStartWith('AWS4-HMAC-SHA256 Credential=AKID/20261201/eu-west-1/bedrock/aws4_request, ');
    expect(calls[0]!.headers['x-api-key']).toBeUndefined();
  });

  test('the stream: event-stream frames come back as the events the client reads', async () => {
    const events = [
      { type: 'message_start', message: { usage: { input_tokens: 5 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    ];
    const bytes = new Uint8Array(events.flatMap((e) => [...chunk(e)]));
    const { calls, fetchFn } = fake(() => new Response(new Blob([bytes]).stream()));
    const c = client(fetchFn, { AWS_BEARER_TOKEN_BEDROCK: 'bedrock-key' });
    const seen: string[] = [];
    c.onDelta = (d) => d.content && seen.push(d.content);
    const r = await c.chat({ messages: [{ role: 'user', content: 'hello' }] });
    expect(r.content).toBe('Hello');
    expect(seen).toEqual(['Hel', 'lo']);
    expect(calls[0]!.url).toEndWith('/invoke-with-response-stream');
    expect(calls[0]!.body.stream).toBeUndefined();
    expect(calls[0]!.headers.authorization).toBe('Bearer bedrock-key');
  });

  test('an exception frame and missing credentials fail with what went wrong', async () => {
    const bad = frame({ ':message-type': 'exception', ':exception-type': 'throttlingException' }, '{"message":"Too many requests"}');
    const { fetchFn } = fake(() => new Response(new Blob([bad]).stream()));
    const c = client(fetchFn);
    c.onDelta = () => {};
    await expect(c.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow('Bedrock: throttlingException: Too many requests');
    const none = client(fake(() => new Response('')).fetchFn, { AWS_SHARED_CREDENTIALS_FILE: '/nonexistent/credentials' });
    await expect(none.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow('Bedrock: no AWS credentials');
  });
});
