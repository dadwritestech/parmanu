import { decodeEntities } from './html';
import { ToolError, type Tool } from './types';
import type { Fetch } from './web';

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

type Env = Record<string, string | undefined>;

/** One search engine: Brave, Tavily and SearXNG take a key or a URL; DuckDuckGo's HTML page needs neither. */
export interface SearchProvider {
  name: string;
  search(query: string, count: number, f: Fetch): Promise<SearchHit[]>;
}

const TIMEOUT_MS = 20_000;
const clean = (s: unknown) => (typeof s === 'string' ? decodeEntities(s.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() : '');

async function json(f: Fetch, name: string, url: string, init: RequestInit): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await f(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new ToolError(`${name} search failed: ${(e as Error).message}`);
  }
  if (!res.ok) throw new ToolError(`${name} search answered ${res.status} ${res.statusText}`.trim());
  return (await res.json()) as Record<string, unknown>;
}

const hits = (list: unknown, snippet: string): SearchHit[] =>
  (Array.isArray(list) ? list : [])
    .map((r: Record<string, unknown>) => ({ title: clean(r.title), url: typeof r.url === 'string' ? r.url : '', snippet: clean(r[snippet]) }))
    .filter((h) => h.url);

export function brave(key: string): SearchProvider {
  return {
    name: 'Brave',
    async search(q, n, f) {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${n}`;
      const body = await json(f, 'Brave', url, { headers: { accept: 'application/json', 'x-subscription-token': key } });
      return hits((body.web as Record<string, unknown> | undefined)?.results, 'description');
    },
  };
}

export function tavily(key: string): SearchProvider {
  return {
    name: 'Tavily',
    async search(q, n, f) {
      const body = await json(f, 'Tavily', 'https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ query: q, max_results: n }),
      });
      return hits(body.results, 'content');
    },
  };
}

export function searxng(base: string): SearchProvider {
  return {
    name: 'SearXNG',
    async search(q, n, f) {
      const body = await json(f, 'SearXNG', `${base.replace(/\/+$/, '')}/search?q=${encodeURIComponent(q)}&format=json`, {
        headers: { accept: 'application/json' },
      });
      return hits(body.results, 'content').slice(0, n);
    },
  };
}

/** DuckDuckGo's result link "//duckduckgo.com/l/?uddg=<url>&…" as the page it points to. */
function ddgTarget(href: string): string {
  const h = decodeEntities(href);
  const m = /[?&]uddg=([^&]+)/.exec(h);
  if (m) return decodeURIComponent(m[1]!);
  return h.startsWith('//') ? `https:${h}` : h;
}

/** The keyless fallback: DuckDuckGo's HTML results page, read like web_fetch reads a page. */
export const duckduckgo: SearchProvider = {
  name: 'DuckDuckGo',
  async search(q, n, f) {
    let res: Response;
    try {
      res = await f(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
        headers: { 'user-agent': 'parmanu', accept: 'text/html' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new ToolError(`DuckDuckGo search failed: ${(e as Error).message}`);
    }
    if (!res.ok) throw new ToolError(`DuckDuckGo search answered ${res.status} ${res.statusText}`.trim());
    const html = await res.text();
    const out: SearchHit[] = [];
    const re = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]*class="[^"]*result__a|$)/g;
    for (let m = re.exec(html); m && out.length < n; m = re.exec(html)) {
      const snip = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/.exec(m[3]!);
      out.push({ title: clean(m[2]), url: ddgTarget(m[1]!), snippet: clean(snip?.[1]) });
    }
    return out;
  },
};

/**
 * The engine from the environment: ANU_SEARCH names one (brave, tavily, searxng, duckduckgo); otherwise the first
 * with a key or URL set (BRAVE_API_KEY, TAVILY_API_KEY, SEARXNG_URL), and DuckDuckGo when none is.
 */
export function pickProvider(env: Env): SearchProvider {
  const braveKey = env.BRAVE_API_KEY || env.BRAVE_SEARCH_API_KEY;
  const searx = env.SEARXNG_URL || env.ANU_SEARXNG_URL;
  const want = env.ANU_SEARCH?.trim().toLowerCase();
  const need = (v: string | undefined, what: string) => {
    if (!v) throw new ToolError(`ANU_SEARCH is ${want}, but ${what} is not set`);
    return v;
  };
  if (want === 'brave') return brave(need(braveKey, 'BRAVE_API_KEY'));
  if (want === 'tavily') return tavily(need(env.TAVILY_API_KEY, 'TAVILY_API_KEY'));
  if (want === 'searxng') return searxng(need(searx, 'SEARXNG_URL'));
  if (want === 'duckduckgo') return duckduckgo;
  if (want) throw new ToolError(`ANU_SEARCH must be brave, tavily, searxng or duckduckgo, not ${want}`);
  if (braveKey) return brave(braveKey);
  if (env.TAVILY_API_KEY) return tavily(env.TAVILY_API_KEY);
  if (searx) return searxng(searx);
  return duckduckgo;
}

const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return '';
  }
};
/** "docs.x.dev" is in "x.dev"; "notx.dev" is not. */
const within = (host: string, domain: string) => {
  const d = domain.trim().toLowerCase().replace(/^\*?\./, '');
  return !!d && (host === d || host.endsWith(`.${d}`));
};
const domains = (v: unknown) => (Array.isArray(v) ? v.filter((d): d is string => typeof d === 'string' && !!d.trim()) : []);

export interface SearchOptions {
  env: Env;
  fetch?: Fetch;
}

/** web_search: results from the configured engine, as numbered title, URL and snippet. */
export function webSearchTool(o: SearchOptions): Tool {
  return {
    readOnly: true,
    schema: {
      name: 'web_search',
      description:
        'Search the web. Returns titles, URLs and snippets; read a result with web_fetch. Use it for current facts, docs and error messages you do not know.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to search for.' },
          max_results: { type: 'number', description: 'How many results. Default 8, at most 20.' },
          allowed_domains: { type: 'array', items: { type: 'string' }, description: 'Only results from these domains.' },
          blocked_domains: { type: 'array', items: { type: 'string' }, description: 'No results from these domains.' },
        },
        required: ['query'],
      },
    },
    async run(args) {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) throw new ToolError('query is required');
      const n = typeof args.max_results === 'number' && args.max_results >= 1 ? Math.min(Math.floor(args.max_results), 20) : 8;
      const allow = domains(args.allowed_domains);
      const block = domains(args.blocked_domains);
      const p = pickProvider(o.env);
      // Filtering after the search can leave few results; ask for more when there is a filter.
      const raw = await p.search(query, allow.length || block.length ? 20 : n, o.fetch ?? fetch);
      const found = raw
        .filter((h) => {
          const host = hostOf(h.url);
          return (!allow.length || allow.some((d) => within(host, d))) && !block.some((d) => within(host, d));
        })
        .slice(0, n);
      if (!found.length) return `No results for "${query}" (${p.name}).`;
      const lines = found.map((h, i) => `${i + 1}. ${h.title || h.url}\n   ${h.url}${h.snippet ? `\n   ${h.snippet}` : ''}`);
      return [`Results for "${query}" (${p.name}):`, '', ...lines].join('\n');
    },
  };
}
