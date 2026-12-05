import { InfraError } from '../llm/client';
import { awsCredentials, sign } from './sigv4';

type Env = Record<string, string | undefined>;

export interface BedrockOptions {
  region: string;
  env: Env;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

export interface AwsEvent {
  headers: Record<string, string>;
  payload: Uint8Array;
}

/** Bytes each non-string header value type takes (types 6 and 7 carry a two-byte length instead). */
const FIXED: Record<number, number> = { 0: 0, 1: 0, 2: 1, 3: 2, 4: 4, 5: 8, 8: 8, 9: 16 };

/**
 * AWS event-stream frames: total length, headers length and a prelude CRC (4 bytes each), the headers, the payload,
 * then a message CRC. String headers are kept; the CRCs are not checked (TLS already guards the bytes).
 */
export async function* awsEvents(body: AsyncIterable<Uint8Array>): AsyncGenerator<AwsEvent> {
  let buf = new Uint8Array(0);
  for await (const chunk of body) {
    const next = new Uint8Array(buf.length + chunk.length);
    next.set(buf);
    next.set(chunk, buf.length);
    buf = next;
    while (buf.length >= 12) {
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const total = view.getUint32(0);
      const hlen = view.getUint32(4);
      if (buf.length < total) break;
      const headers: Record<string, string> = {};
      let at = 12;
      while (at < 12 + hlen) {
        const nlen = buf[at]!;
        const name = new TextDecoder().decode(buf.subarray(at + 1, at + 1 + nlen));
        const type = buf[at + 1 + nlen]!;
        at += 2 + nlen;
        if (type === 6 || type === 7) {
          const vlen = view.getUint16(at);
          if (type === 7) headers[name] = new TextDecoder().decode(buf.subarray(at + 2, at + 2 + vlen));
          at += 2 + vlen;
        } else at += FIXED[type] ?? 0;
      }
      yield { headers, payload: buf.slice(12 + hlen, total - 4) };
      buf = buf.slice(total);
    }
  }
}

/** Bedrock's stream as the server-sent events the Anthropic client reads; an exception frame fails the request. */
async function* toSse(body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const out = new TextEncoder();
  for await (const e of awsEvents(body)) {
    const text = new TextDecoder().decode(e.payload);
    if (e.headers[':message-type'] === 'exception' || e.headers[':message-type'] === 'error') {
      let msg = text;
      try {
        msg = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {
        // Not JSON: the raw text says what went wrong.
      }
      throw new InfraError(`Bedrock: ${e.headers[':exception-type'] ?? e.headers[':error-code'] ?? 'error'}: ${msg}`.slice(0, 400));
    }
    const bytes = (JSON.parse(text) as { bytes?: string }).bytes;
    if (bytes) yield out.encode(`data: ${Buffer.from(bytes, 'base64').toString('utf8')}\n\n`);
  }
}

/**
 * A fetch for the Anthropic client: POST <baseUrl>/messages becomes Bedrock's InvokeModel (or
 * InvokeModelWithResponseStream) for the body's model, at the base URL's host. AWS_BEARER_TOKEN_BEDROCK goes as a
 * bearer token; otherwise the request is signed with SigV4 and the AWS credentials.
 */
export function bedrockFetch(o: BedrockOptions): typeof fetch {
  const f = o.fetchFn ?? fetch;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const { model, stream, ...rest } = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const body = JSON.stringify({ anthropic_version: 'bedrock-2023-05-31', ...rest });
    const origin = new URL(String(input instanceof Request ? input.url : input)).origin;
    const url = `${origin}/model/${encodeURIComponent(String(model))}/${stream ? 'invoke-with-response-stream' : 'invoke'}`;
    const base = { 'content-type': 'application/json', accept: stream ? 'application/vnd.amazon.eventstream' : 'application/json' };
    let headers: Record<string, string>;
    if (o.env.AWS_BEARER_TOKEN_BEDROCK) headers = { ...base, authorization: `Bearer ${o.env.AWS_BEARER_TOKEN_BEDROCK}` };
    else {
      const creds = awsCredentials(o.env);
      if (!creds) {
        throw new InfraError('Bedrock: no AWS credentials. Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, AWS_PROFILE, or AWS_BEARER_TOKEN_BEDROCK');
      }
      headers = sign({ method: 'POST', url, headers: base, body, region: o.region, service: 'bedrock', creds, now: o.now?.() });
    }
    const res = await f(url, { method: 'POST', headers, body, signal: init?.signal });
    if (!res.ok || !stream || !res.body) return res;
    const it = toSse(res.body as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
    const sse = new ReadableStream<Uint8Array>({
      async pull(c) {
        const r = await it.next();
        if (r.done) c.close();
        else c.enqueue(r.value);
      },
    });
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
}
