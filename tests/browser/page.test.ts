import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../../src/browser/launch';
import { BrowserPage } from '../../src/browser/page';

const failure = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);
const bin = findBrowser(process.env);

const PAGES: Record<string, string> = {
  '/': `<title>Home</title><h1>Hello</h1><p>Some text</p>
<a href="/next">Next page</a>
<button onclick="document.getElementById('out').textContent='clicked'">Press me</button>
<input placeholder="Search" name="q">
<div id="out"></div>
<input type="hidden" name="h" value="1">
<button style="display:none">Hidden</button>`,
  '/next': `<title>Next</title><form action="/found"><input name="q" aria-label="Query"><button>Go</button></form>`,
};

describe.skipIf(!bin)('BrowserPage (a real headless browser)', () => {
  let server: ReturnType<typeof Bun.serve>;
  let page: BrowserPage;
  let base: string;

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const u = new URL(req.url);
        const html = u.pathname === '/found' ? `<title>Found</title><p>You searched for ${u.searchParams.get('q')}</p>` : PAGES[u.pathname];
        return html ? new Response(html, { headers: { 'content-type': 'text/html' } }) : new Response('not found', { status: 404 });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    page = await BrowserPage.start({ bin: bin!, profileDir: mkdtempSync(join(tmpdir(), 'parmanu-browser-')) });
  }, 30_000);

  afterAll(async () => {
    await page?.close();
    server?.stop(true);
  });

  test('open and snapshot: title, URL, visible text, and the visible interactive elements with refs', async () => {
    await page.open(`${base}/`);
    const s = await page.snapshot();
    expect(s.title).toBe('Home');
    expect(s.url).toBe(`${base}/`);
    expect(s.text).toContain('Hello');
    expect(s.text).toContain('Some text');
    expect(s.elements).toEqual([
      { ref: 1, role: 'link', name: 'Next page' },
      { ref: 2, role: 'button', name: 'Press me' },
      { ref: 3, role: 'textbox', name: 'Search' },
    ]);
  }, 20_000);

  test('click runs the page script; a click on a link follows it', async () => {
    await page.open(`${base}/`);
    await page.snapshot();
    await page.click(2);
    expect((await page.snapshot()).text).toContain('clicked');
    await page.click(1);
    const s = await page.snapshot();
    expect(s.title).toBe('Next');
    expect(s.url).toBe(`${base}/next`);
    expect(s.elements).toEqual([
      { ref: 1, role: 'textbox', name: 'Query' },
      { ref: 2, role: 'button', name: 'Go' },
    ]);
  }, 20_000);

  test('type with submit sends the form; back returns; a screenshot is a PNG', async () => {
    await page.open(`${base}/next`);
    await page.snapshot();
    await page.type(1, 'cats', true);
    const found = await page.snapshot();
    expect(found.title).toBe('Found');
    expect(found.text).toContain('You searched for cats');
    await page.back();
    expect((await page.snapshot()).title).toBe('Next');
    await page.scroll('down');
    await page.press('Tab');
    const png = await page.screenshot();
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  }, 30_000);

  test('a stale ref, an unknown key and a page that does not load are errors that say what to do', async () => {
    await page.open(`${base}/`);
    await page.snapshot();
    expect(await failure(page.click(99))).toBe('no element [99] on the page; read the page again for fresh refs');
    expect(await failure(page.press('Hyper'))).toStartWith('unknown key: Hyper; use one of: Enter, Tab, Escape, Backspace');
    expect(await failure(page.open('http://127.0.0.1:9/'))).toStartWith('could not open http://127.0.0.1:9/: net::ERR_');
  }, 20_000);
});
