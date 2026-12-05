import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeEntities, htmlTitle, htmlToMarkdown } from '../../src/tools/html';
import { ToolError } from '../../src/tools/types';
import { checkUrl, type Fetch, webFetchTool } from '../../src/tools/web';
import { makeCtx } from '../helpers/ctx';

const ctx = () => makeCtx(mkdtempSync(join(tmpdir(), 'parmanu-web-')));

/** A fake fetch serving fixed pages: url → [status, headers, body]. */
function site(pages: Record<string, [number, Record<string, string>, string]>, seen: string[] = []): Fetch {
  return async (url) => {
    seen.push(url);
    const p = pages[url];
    if (!p) return new Response('missing', { status: 404, statusText: 'Not Found' });
    return new Response(p[2], { status: p[0], headers: p[1] });
  };
}

describe('htmlToMarkdown', () => {
  test('keeps headings, links, lists and code; drops scripts and styles', () => {
    const html = `<html><head><title>Docs &amp; more</title><style>p{}</style></head><body>
      <script>alert(1)</script><h1>Install</h1><p>Run <code>npm i x</code> then see <a href="/guide">the guide</a>.</p>
      <ul><li>one</li><li>two</li></ul><pre>line 1
  line 2</pre></body></html>`;
    expect(htmlTitle(html)).toBe('Docs & more');
    expect(htmlToMarkdown(html, 'https://x.dev/a/b')).toBe(
      '# Install\n\nRun `npm i x` then see [the guide](https://x.dev/guide).\n\n- one\n- two\n\n```\nline 1\n  line 2\n```',
    );
  });

  test('decodes numeric and named entities', () => {
    expect(decodeEntities('a &lt;b&gt; &#39;c&#x27; &bogus;')).toBe("a <b> 'c' &bogus;");
  });
});

describe('web_fetch', () => {
  test('returns HTML as markdown with its URL and title', async () => {
    const t = webFetchTool({ fetch: site({ 'https://x.dev/': [200, { 'content-type': 'text/html' }, '<title>X</title><h2>Hi</h2>'] }) });
    expect(await t.run({ url: 'https://x.dev/' }, ctx())).toBe('URL: https://x.dev/\n\nTitle: X\n\n## Hi');
  });

  test('pages through long text with offset, and caches the page', async () => {
    const seen: string[] = [];
    const t = webFetchTool({ fetch: site({ 'https://x.dev/t': [200, { 'content-type': 'text/plain' }, 'abcdefghij'] }, seen) });
    const c = ctx();
    expect(await t.run({ url: 'https://x.dev/t', max_chars: 4 }, c)).toBe(
      'URL: https://x.dev/t\n\nabcd\n\n[6 more characters: call web_fetch with offset 4]',
    );
    expect(await t.run({ url: 'https://x.dev/t', offset: 8, max_chars: 4 }, c)).toBe('URL: https://x.dev/t (from character 8)\n\nij');
    expect(seen).toEqual(['https://x.dev/t']);
  });

  test('follows a same-host redirect but reports one to another host', async () => {
    const f = site({
      'https://x.dev/old': [301, { location: '/new' }, ''],
      'https://x.dev/new': [200, { 'content-type': 'text/plain' }, 'moved here'],
      'https://x.dev/away': [302, { location: 'https://evil.example/' }, ''],
    });
    const t = webFetchTool({ fetch: f });
    expect(await t.run({ url: 'https://x.dev/old' }, ctx())).toBe('URL: https://x.dev/new\n\nmoved here');
    expect(await t.run({ url: 'https://x.dev/away' }, ctx())).toContain('redirects to another host: https://evil.example/');
  });

  test('refuses other schemes, errors and binary content', async () => {
    const t = webFetchTool({ fetch: site({ 'https://x.dev/img': [200, { 'content-type': 'image/png' }, 'PNG'] }) });
    expect(() => checkUrl('file:///etc/passwd')).toThrow(ToolError);
    await expect(t.run({ url: 'ftp://x.dev/' }, ctx())).rejects.toThrow('only http and https');
    await expect(t.run({ url: 'https://x.dev/gone' }, ctx())).rejects.toThrow('answered 404 Not Found');
    await expect(t.run({ url: 'https://x.dev/img' }, ctx())).rejects.toThrow('is not text (image/png)');
  });
});
