import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserError } from '../../src/browser/launch';
import type { Snapshot } from '../../src/browser/page';
import { type BrowserLike, BrowserHolder, browserTool } from '../../src/tools/browser';
import { makeCtx } from '../helpers/ctx';

const failure = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);

/** A page that records its calls and shows a fixed snapshot. */
function fakePage(snap: Partial<Snapshot> = {}) {
  const calls: string[] = [];
  const page: BrowserLike = {
    async open(url) {
      calls.push(`open ${url}`);
      if (url.includes('down')) throw new BrowserError(`could not open ${url}: net::ERR_NAME_NOT_RESOLVED`);
    },
    async snapshot() {
      calls.push('snapshot');
      return { title: 'Home', url: 'https://example.com/', text: 'Hello\nworld', elements: [{ ref: 1, role: 'link', name: 'More' }], ...snap };
    },
    async click(ref) {
      calls.push(`click ${ref}`);
    },
    async type(ref, text, submit) {
      calls.push(`type ${ref} ${text} ${submit}`);
    },
    async press(key) {
      calls.push(`press ${key}`);
    },
    async scroll(direction) {
      calls.push(`scroll ${direction}`);
    },
    async screenshot() {
      calls.push('screenshot');
      return Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    },
    async back() {
      calls.push('back');
    },
    async close() {
      calls.push('close');
    },
  };
  return { page, calls };
}

function setup(snap: Partial<Snapshot> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'parmanu-browsertool-'));
  const { page, calls } = fakePage(snap);
  let starts = 0;
  const holder = new BrowserHolder(async () => {
    starts++;
    return page;
  });
  return { root, calls, holder, tool: browserTool(holder), ctx: makeCtx(root), starts: () => starts };
}

const READ = 'Home\nhttps://example.com/\n\nHello\nworld\n\nElements:\n[1] link "More"';

describe('browser tool', () => {
  test('open starts the browser once and shows the page; actions show the page after them', async () => {
    const { tool, ctx, calls, starts } = setup();
    expect(await tool.run({ op: 'open', url: 'example.com' }, ctx)).toBe(READ);
    expect(await tool.run({ op: 'read' }, ctx)).toBe(READ);
    expect(await tool.run({ op: 'click', ref: 1 }, ctx)).toBe(READ);
    expect(await tool.run({ op: 'type', ref: 1, text: 'hi', submit: true }, ctx)).toBe(READ);
    expect(await tool.run({ op: 'type', ref: 1, text: 'yo' }, ctx)).toBe(READ);
    expect(await tool.run({ op: 'press', key: 'Enter' }, ctx)).toBe(READ);
    expect(await tool.run({ op: 'scroll', direction: 'down' }, ctx)).toBe(READ);
    expect(await tool.run({ op: 'back' }, ctx)).toBe(READ);
    expect(starts()).toBe(1);
    expect(calls.filter((c) => c !== 'snapshot')).toEqual([
      'open https://example.com',
      'click 1',
      'type 1 hi true',
      'type 1 yo false',
      'press Enter',
      'scroll down',
      'back',
    ]);
  });

  test('long text is cut, many elements are cut, no elements says none', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ ref: i + 1, role: 'button', name: `b${i + 1}` }));
    const { tool, ctx } = setup({ text: 'x'.repeat(5_000), elements: many });
    const out = await tool.run({ op: 'read' }, ctx);
    expect(out).toContain(`\n\n${'x'.repeat(4_000)}…\n\nElements:\n[1] button "b1"\n`);
    expect(out).toEndWith('[100] button "b100"\n… 20 more elements');
    const bare = setup({ elements: [] });
    expect(await bare.tool.run({ op: 'read' }, bare.ctx)).toBe('Home\nhttps://example.com/\n\nHello\nworld\n\nElements: none');
  });

  test('a screenshot is saved under .anu/shots with the first free number', async () => {
    const { tool, ctx, root } = setup();
    expect(await tool.run({ op: 'screenshot' }, ctx)).toBe('saved a screenshot of https://example.com/ to .anu/shots/shot-1.png (7 bytes)');
    expect(await tool.run({ op: 'screenshot' }, ctx)).toBe('saved a screenshot of https://example.com/ to .anu/shots/shot-2.png (7 bytes)');
    expect([...readFileSync(join(root, '.anu', 'shots', 'shot-1.png'))]).toEqual([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    expect(existsSync(join(root, '.anu', 'shots', 'shot-3.png'))).toBe(false);
  });

  test('close closes the page; the next call starts a new browser', async () => {
    const { tool, ctx, holder, starts, calls } = setup();
    expect(await tool.run({ op: 'close' }, ctx)).toBe('the browser is not open');
    await tool.run({ op: 'read' }, ctx);
    expect(holder.running).toBe(true);
    expect(await tool.run({ op: 'close' }, ctx)).toBe('closed the browser');
    expect(holder.running).toBe(false);
    expect(calls).toContain('close');
    await tool.run({ op: 'read' }, ctx);
    expect(starts()).toBe(2);
    await holder.close();
    expect(holder.running).toBe(false);
  });

  test('bad arguments and browser errors come back as errors the model reads', async () => {
    const { tool, ctx } = setup();
    expect(await failure(tool.run({ op: 'fly' }, ctx))).toBe('op must be one of: open, read, click, type, press, scroll, screenshot, back, close');
    expect(await failure(tool.run({ op: 'open' }, ctx))).toBe('open needs url, e.g. https://example.com');
    expect(await failure(tool.run({ op: 'open', url: 'ftp://x.org/' }, ctx))).toBe('only http and https pages can be opened, not ftp://x.org/');
    expect(await failure(tool.run({ op: 'click' }, ctx))).toBe('click needs ref, the number in [ ] from read');
    expect(await failure(tool.run({ op: 'type', ref: 1 }, ctx))).toBe('type needs ref and text');
    expect(await failure(tool.run({ op: 'press' }, ctx))).toBe('press needs key, e.g. Enter');
    expect(await failure(tool.run({ op: 'scroll', direction: 'left' }, ctx))).toBe('scroll direction must be up or down');
    expect(await failure(tool.run({ op: 'open', url: 'https://down.example/' }, ctx))).toBe(
      'could not open https://down.example/: net::ERR_NAME_NOT_RESOLVED',
    );
  });

  test('a browser that cannot start is an error the model reads, and the next call tries again', async () => {
    let tries = 0;
    const holder = new BrowserHolder(async () => {
      tries++;
      throw new BrowserError('no Chrome, Edge or Chromium found; install one or set ANU_BROWSER to its path');
    });
    const tool = browserTool(holder);
    const ctx = makeCtx(mkdtempSync(join(tmpdir(), 'parmanu-browsertool-')));
    expect(await failure(tool.run({ op: 'read' }, ctx))).toBe('no Chrome, Edge or Chromium found; install one or set ANU_BROWSER to its path');
    await failure(tool.run({ op: 'read' }, ctx));
    expect(tries).toBe(2);
  });
});
