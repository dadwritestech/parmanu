import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickProvider, webSearchTool } from '../../src/tools/search';
import type { Fetch } from '../../src/tools/web';
import { makeCtx } from '../helpers/ctx';

const ctx = () => makeCtx(mkdtempSync(join(tmpdir(), 'parmanu-search-')));

interface Seen {
  url: string;
  init?: RequestInit;
}

const answer = (body: unknown, seen: Seen[], type = 'application/json'): Fetch => async (url, init) => {
  seen.push({ url, init });
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { headers: { 'content-type': type } });
};

describe('pickProvider', () => {
  test('ANU_SEARCH wins, then the first key or URL set, then DuckDuckGo', () => {
    expect(pickProvider({}).name).toBe('DuckDuckGo');
    expect(pickProvider({ SEARXNG_URL: 'http://s' }).name).toBe('SearXNG');
    expect(pickProvider({ TAVILY_API_KEY: 't', SEARXNG_URL: 'http://s' }).name).toBe('Tavily');
    expect(pickProvider({ BRAVE_API_KEY: 'b', TAVILY_API_KEY: 't' }).name).toBe('Brave');
    expect(pickProvider({ ANU_SEARCH: 'duckduckgo', BRAVE_API_KEY: 'b' }).name).toBe('DuckDuckGo');
    expect(() => pickProvider({ ANU_SEARCH: 'tavily' })).toThrow('TAVILY_API_KEY is not set');
    expect(() => pickProvider({ ANU_SEARCH: 'bing' })).toThrow('must be brave, tavily, searxng or duckduckgo');
  });
});

describe('web_search', () => {
  test('Brave: sends the key in a header and lists the results', async () => {
    const seen: Seen[] = [];
    const f = answer({ web: { results: [{ title: 'Bun <strong>docs</strong>', url: 'https://bun.sh/docs', description: 'The &quot;fast&quot; one' }] } }, seen);
    const t = webSearchTool({ env: { BRAVE_API_KEY: 'k1' }, fetch: f });
    expect(await t.run({ query: 'bun test' }, ctx())).toBe('Results for "bun test" (Brave):\n\n1. Bun docs\n   https://bun.sh/docs\n   The "fast" one');
    expect(seen[0]!.url).toBe('https://api.search.brave.com/res/v1/web/search?q=bun%20test&count=8');
    expect((seen[0]!.init!.headers as Record<string, string>)['x-subscription-token']).toBe('k1');
  });

  test('Tavily: posts the query with a bearer key', async () => {
    const seen: Seen[] = [];
    const t = webSearchTool({ env: { TAVILY_API_KEY: 'k2' }, fetch: answer({ results: [{ title: 'A', url: 'https://a.dev', content: 'aa' }] }, seen) });
    expect(await t.run({ query: 'q', max_results: 3 }, ctx())).toContain('1. A\n   https://a.dev\n   aa');
    expect(JSON.parse(String(seen[0]!.init!.body))).toEqual({ query: 'q', max_results: 3 });
    expect((seen[0]!.init!.headers as Record<string, string>).authorization).toBe('Bearer k2');
  });

  test('SearXNG: filters by allowed and blocked domains', async () => {
    const seen: Seen[] = [];
    const results = [
      { title: 'A', url: 'https://docs.a.dev/x', content: '' },
      { title: 'B', url: 'https://b.dev/', content: '' },
      { title: 'NotA', url: 'https://nota.dev/', content: '' },
    ];
    const t = webSearchTool({ env: { SEARXNG_URL: 'http://s.local/' }, fetch: answer({ results }, seen) });
    expect(await t.run({ query: 'x', allowed_domains: ['a.dev'] }, ctx())).toBe('Results for "x" (SearXNG):\n\n1. A\n   https://docs.a.dev/x');
    expect(await t.run({ query: 'x', blocked_domains: ['a.dev', 'b.dev'] }, ctx())).toContain('1. NotA');
    expect(seen[0]!.url).toBe('http://s.local/search?q=x&format=json');
  });

  test('DuckDuckGo: reads the HTML results page without a key', async () => {
    const html = `<div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fex.dev%2Fp&amp;rut=1">Ex <b>page</b></a>
      <a class="result__snippet" href="x">An &amp; example</a></div>
      <div class="result"><a class="result__a" href="https://two.dev/">Two</a></div>`;
    const seen: Seen[] = [];
    const t = webSearchTool({ env: {}, fetch: answer(html, seen, 'text/html') });
    expect(await t.run({ query: 'ex' }, ctx())).toBe(
      'Results for "ex" (DuckDuckGo):\n\n1. Ex page\n   https://ex.dev/p\n   An & example\n2. Two\n   https://two.dev/',
    );
    expect(seen[0]!.url).toBe('https://html.duckduckgo.com/html/?q=ex');
  });

  test('no results and an empty query', async () => {
    const t = webSearchTool({ env: { SEARXNG_URL: 'http://s' }, fetch: answer({ results: [] }, []) });
    expect(await t.run({ query: 'zzz' }, ctx())).toBe('No results for "zzz" (SearXNG).');
    await expect(t.run({ query: ' ' }, ctx())).rejects.toThrow('query is required');
  });
});
