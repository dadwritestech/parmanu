import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserError } from '../browser/launch';
import type { BrowserPage, Snapshot } from '../browser/page';
import { ToolError, type Tool } from './types';

/** What the tool needs of a page (BrowserPage has all of it; tests pass a fake). */
export type BrowserLike = Pick<BrowserPage, 'open' | 'snapshot' | 'click' | 'type' | 'press' | 'scroll' | 'screenshot' | 'back' | 'close'>;

/** Starts the browser on first use and keeps it until close(). */
export class BrowserHolder {
  private startFn: () => Promise<BrowserLike>;
  private page: BrowserLike | null = null;
  private started = false;
  private closing = false;

  constructor(start: () => Promise<BrowserLike>) {
    this.startFn = start;
  }

  /** The page, starting the browser when there is none. A failed start is thrown, and the next get() tries again. */
  async get(): Promise<BrowserLike> {
    if (this.closing) throw new ToolError('the browser is not open');
    if (this.page) return this.page;
    let p: BrowserLike;
    try {
      p = await this.startFn();
    } catch (e) {
      this.started = false;
      if (e instanceof BrowserError) throw new ToolError(e.message);
      throw e;
    }
    this.page = p;
    this.started = true;
    return p;
  }

  get running(): boolean {
    return this.started && !this.closing;
  }

  /** Closes the browser if it is open. */
  async close(): Promise<void> {
    if (!this.page) return;
    const p = this.page;
    this.page = null;
    this.started = false;
    this.closing = true;
    await p.close();
    this.closing = false;
  }
}

/** The browser tool. */
export function browserTool(holder: BrowserHolder): Tool {
  const OPS = ['open', 'read', 'click', 'type', 'press', 'scroll', 'screenshot', 'back', 'close'];

  return {
    readOnly: true,
    schema: {
      name: 'browser',
      description:
        'Drive a real web browser (Chrome, Edge or Chromium). op: open {url} loads a page; read shows its title, URL, text and the elements you can use as [ref] role "name"; click {ref}; type {ref, text, submit?} replaces a field\'s text (submit presses Enter); press {key} (Enter, Tab, Escape, arrows…); scroll {direction: up|down}; screenshot saves a PNG; back; close. Every action returns the page as read shows it. Refs change when the page changes: use the latest read.',
      parameters: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: OPS, description: 'The operation to perform.' },
          url: { type: 'string', description: 'The URL to open (for op: open).' },
          ref: { type: 'integer', description: 'The element reference from read.' },
          text: { type: 'string', description: 'The text to type (for op: type).' },
          submit: { type: 'boolean', description: 'Whether to press Enter after typing.' },
          key: { type: 'string', description: 'The key to press (for op: press).' },
          direction: { type: 'string', enum: ['up', 'down'], description: 'Scroll direction.' },
        },
        required: ['op'],
      },
    },
    async run(args: Record<string, unknown>, ctx: { root: string }): Promise<string> {
      const op = args.op;
      if (typeof op !== 'string' || !OPS.includes(op)) {
        throw new ToolError('op must be one of: ' + OPS.join(', '));
      }

      // close: special handling, never starts browser
      if (op === 'close') {
        if (!holder.running) return 'the browser is not open';
        await holder.close();
        return 'closed the browser';
      }

      // Validate arguments before starting browser
      if (op === 'open') {
        const url = args.url;
        if (typeof url !== 'string' || !url.trim()) {
          throw new ToolError('open needs url, e.g. https://example.com');
        }
        let finalUrl = url.trim();
        if (!finalUrl.includes('://')) {
          finalUrl = 'https://' + finalUrl;
        }
        try {
          const u = new URL(finalUrl);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') {
            throw new ToolError(`only http and https pages can be opened, not ${finalUrl}`);
          }
        } catch (e) {
          if (e instanceof ToolError) throw e;
          throw new ToolError(`open needs url, e.g. https://example.com`);
        }
        try {
          const page = await holder.get();
          await page.open(finalUrl);
          return pageSnapshotText(await page.snapshot());
        } catch (e) {
          if (e instanceof ToolError) throw e;
          if (e instanceof BrowserError) throw new ToolError(e.message);
          throw e;
        }
      }

      if (op === 'click') {
        const ref = args.ref;
        if (typeof ref !== 'number' || !Number.isInteger(ref) || ref <= 0) {
          throw new ToolError('click needs ref, the number in [ ] from read');
        }
        try {
          const page = await holder.get();
          await page.click(ref);
          return pageSnapshotText(await page.snapshot());
        } catch (e) {
          if (e instanceof ToolError) throw e;
          if (e instanceof BrowserError) throw new ToolError(e.message);
          throw e;
        }
      }

      if (op === 'type') {
        const ref = args.ref;
        const text = args.text;
        if (typeof ref !== 'number' || !Number.isInteger(ref) || ref <= 0 || typeof text !== 'string') {
          throw new ToolError('type needs ref and text');
        }
        try {
          const page = await holder.get();
          await page.type(ref, text, args.submit === true);
          return pageSnapshotText(await page.snapshot());
        } catch (e) {
          if (e instanceof ToolError) throw e;
          if (e instanceof BrowserError) throw new ToolError(e.message);
          throw e;
        }
      }

      if (op === 'press') {
        const key = args.key;
        if (typeof key !== 'string' || !key.trim()) {
          throw new ToolError('press needs key, e.g. Enter');
        }
        try {
          const page = await holder.get();
          await page.press(key);
          return pageSnapshotText(await page.snapshot());
        } catch (e) {
          if (e instanceof ToolError) throw e;
          if (e instanceof BrowserError) throw new ToolError(e.message);
          throw e;
        }
      }

      if (op === 'scroll') {
        const direction = args.direction;
        if (direction !== 'up' && direction !== 'down') {
          throw new ToolError('scroll direction must be up or down');
        }
        try {
          const page = await holder.get();
          await page.scroll(direction);
          return pageSnapshotText(await page.snapshot());
        } catch (e) {
          if (e instanceof ToolError) throw e;
          if (e instanceof BrowserError) throw new ToolError(e.message);
          throw e;
        }
      }

      if (op === 'screenshot') {
        try {
          const page = await holder.get();
          const snap = await page.snapshot();
          const png = await page.screenshot();
          const shotsDir = join(ctx.root, '.anu', 'shots');
          if (!existsSync(shotsDir)) {
            mkdirSync(shotsDir, { recursive: true });
          }
          let n = 1;
          while (existsSync(join(shotsDir, `shot-${n}.png`))) n++;
          writeFileSync(join(shotsDir, `shot-${n}.png`), png);
          return `saved a screenshot of ${snap.url} to .anu/shots/shot-${n}.png (${png.byteLength} bytes)`;
        } catch (e) {
          if (e instanceof ToolError) throw e;
          if (e instanceof BrowserError) throw new ToolError(e.message);
          throw e;
        }
      }

      if (op === 'back') {
        try {
          const page = await holder.get();
          await page.back();
          return pageSnapshotText(await page.snapshot());
        } catch (e) {
          if (e instanceof ToolError) throw e;
          if (e instanceof BrowserError) throw new ToolError(e.message);
          throw e;
        }
      }

      // op === 'read'
      try {
        const page = await holder.get();
        return pageSnapshotText(await page.snapshot());
      } catch (e) {
        if (e instanceof ToolError) throw e;
        if (e instanceof BrowserError) throw new ToolError(e.message);
        throw e;
      }
    },
  };
}

function pageSnapshotText(snap: Snapshot): string {
  const titleLine = snap.title;
  const urlLine = snap.url;
  let text = snap.text;
  if (text.length > 4000) {
    text = text.slice(0, 4000) + '…';
  }
  const elements = snap.elements;

  if (elements.length === 0) {
    return `${titleLine}\n${urlLine}\n\n${text}\n\nElements: none`;
  }

  const lines: string[] = [];
  const show = elements.length > 100 ? elements.slice(0, 100) : elements;
  for (const el of show) {
    lines.push(`[${el.ref}] ${el.role} "${el.name}"`);
  }
  const parts = [`${titleLine}\n${urlLine}\n\n${text}\n\nElements:`];
  parts.push(lines.join('\n'));
  if (elements.length > 100) {
    parts.push(`… ${elements.length - 100} more elements`);
  }
  return parts.join('\n');
}
