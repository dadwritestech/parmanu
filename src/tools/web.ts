import { htmlTitle, htmlToMarkdown } from './html';
import { ToolError, type Tool } from './types';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface WebOptions {
  /** Stands in for the global fetch (tests). */
  fetch?: Fetch;
  now?: () => number;
}

const DEFAULT_CHARS = 20_000;
const MAX_CHARS = 100_000;
const MAX_BYTES = 5_000_000;
const MAX_REDIRECTS = 5;
const CACHE_MS = 15 * 60_000;
const TIMEOUT_MS = 30_000;
const UA = 'parmanu';

/** The URL as a checked http(s) URL; anything else is a ToolError the model can fix. */
export function checkUrl(v: unknown): URL {
  if (typeof v !== 'string' || !v.trim()) throw new ToolError('url is required');
  let u: URL;
  try {
    u = new URL(v.trim());
  } catch {
    throw new ToolError(`not a URL: ${v}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ToolError(`only http and https URLs can be fetched, not ${u.protocol}`);
  return u;
}

const intArg = (v: unknown, def: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), max) : def;

interface Page {
  url: string;
  text: string;
  at: number;
}

/**
 * web_fetch: one page as text. HTML becomes markdown; text, JSON and XML come as they are. Long pages come in parts
 * (offset). A redirect to another host is not followed: the model is told the new URL, so a domain rule still holds.
 */
export function webFetchTool(o: WebOptions = {}): Tool {
  const cache = new Map<string, Page>();
  const now = o.now ?? Date.now;
  const get = async (start: URL): Promise<Page | string> => {
    const hit = cache.get(start.href);
    if (hit && now() - hit.at < CACHE_MS) return hit;
    const f = o.fetch ?? fetch;
    let url = start;
    for (let hop = 0; ; hop++) {
      let res: Response;
      try {
        res = await f(url.href, {
          redirect: 'manual',
          headers: { 'user-agent': UA, accept: 'text/html,text/plain,application/json,*/*;q=0.5' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (e) {
        throw new ToolError(`could not fetch ${url.href}: ${(e as Error).message}`);
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        const next = new URL(res.headers.get('location')!, url);
        if (next.host !== url.host) return `${url.href} redirects to another host: ${next.href}\nCall web_fetch with that URL to read it.`;
        if (hop >= MAX_REDIRECTS) throw new ToolError(`too many redirects from ${start.href}`);
        url = next;
        continue;
      }
      if (!res.ok) throw new ToolError(`${url.href} answered ${res.status} ${res.statusText}`.trim());
      const type = (res.headers.get('content-type') ?? '').toLowerCase();
      const textual = !type || /^text\/|json|xml|javascript|yaml|markdown/.test(type);
      if (!textual) throw new ToolError(`${url.href} is not text (${type})`);
      const body = (await res.text()).slice(0, MAX_BYTES);
      const html = type.includes('html') || (!type && /^\s*<(!doctype|html)/i.test(body));
      const title = html ? htmlTitle(body) : '';
      const text = html ? `${title ? `Title: ${title}\n\n` : ''}${htmlToMarkdown(body, url.href)}` : body;
      const page = { url: url.href, text, at: now() };
      cache.set(start.href, page);
      return page;
    }
  };
  return {
    readOnly: true,
    schema: {
      name: 'web_fetch',
      description:
        'Fetch a web page (http or https) and read it as text: HTML comes as markdown. Long pages come in parts: call again with the offset it gives. Use it for docs, issues and pages the user names; do not guess URLs.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The full URL, with http:// or https://.' },
          offset: { type: 'number', description: 'Where to start in the text (for the next part of a long page). Default 0.' },
          max_chars: { type: 'number', description: `How much text to return. Default ${DEFAULT_CHARS}, at most ${MAX_CHARS}.` },
        },
        required: ['url'],
      },
    },
    async run(args) {
      const page = await get(checkUrl(args.url));
      if (typeof page === 'string') return page;
      const offset = intArg(args.offset, 0, Number.MAX_SAFE_INTEGER);
      const size = intArg(args.max_chars, DEFAULT_CHARS, MAX_CHARS) || DEFAULT_CHARS;
      const part = page.text.slice(offset, offset + size);
      const rest = page.text.length - offset - part.length;
      const head = `URL: ${page.url}${offset ? ` (from character ${offset})` : ''}`;
      const tail = rest > 0 ? `\n\n[${rest} more characters: call web_fetch with offset ${offset + part.length}]` : '';
      return `${head}\n\n${part || '(nothing here)'}${tail}`;
    },
  };
}
