import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cdp } from './cdp';
import { launchBrowser, type Launched } from './launch';
import { type Change, type Control, PROBE, STUBS, type Watched } from './lookpage';

/**
 * The page walk: opens a page in a real headless browser, uses each control the way a person would, and writes down
 * what happened. A small model writes small tests: they pass while the bars never move, the canvas cannot be drawn on
 * and Pause does nothing. This evidence does not depend on the model at all. It states facts only; whether a fact is
 * wrong for the task is the model's call.
 */
export interface LookResult {
  /** What happened, as text for the model. */
  report: string;
  /** Wrong for any page: uncaught errors, a blank page, NaN on screen, a page that froze. */
  hard: string[];
  /** Suspicious: buttons that never changed anything visible, and a Pause or Stop that stopped nothing. The model decides. */
  dead: string[];
  controls: number;
  ms: number;
}

export interface LookOpts {
  bin: string;
  url: string;
  /** Stop starting new steps after this long. */
  budgetMs?: number;
  /** The longest one action is watched. */
  watchMs?: number;
  /** Pages open at the same time. */
  lanes?: number;
  maxControls?: number;
}

const TYPED = 'Look test';
/** A page that has not changed for this long has stopped; longer than one second, so a ticking clock counts as moving. */
const QUIET = 1400;
const SETTLE = 350;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

class Froze extends Error {}

/** One fresh page in its own browser context: own storage, nothing left over from another control. */
class Tab {
  errors: string[] = [];
  notes: string[] = [];
  blocked = 0;
  /** A script from the network did not arrive (offline, a dead CDN): what then fails is not the page's own code. */
  scriptMissing = false;
  private world = 0;
  private constructor(
    private readonly cdp: Cdp,
    readonly contextId: string,
    private readonly sid: string,
    private readonly off: Array<() => void>,
  ) {}

  static async open(cdp: Cdp, url: string): Promise<Tab> {
    const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId, width: 1280, height: 800 });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const off: Array<() => void> = [];
    const tab = new Tab(cdp, browserContextId, sessionId, off);
    const on = (m: string, h: (p: any) => void) => off.push(cdp.on(m, (p, sid) => sid === sessionId && h(p)));
    on('Runtime.exceptionThrown', (p) => tab.error(p.exceptionDetails));
    on('Runtime.consoleAPICalled', (p) => {
      const t = (p.args ?? []).map((x: any) => String(x.value ?? x.description ?? '')).join(' ');
      if (t.startsWith('__look__')) tab.note(t.slice(8));
    });
    on('Log.entryAdded', ({ entry }) => {
      if (entry.level === 'error' && entry.source === 'network' && /^file:/.test(entry.url ?? '')) tab.note(`could not load ${entry.url.split('/').pop()}`);
    });
    on('Network.loadingFailed', (p) => {
      if (p.type === 'Script' && p.blockedReason === undefined) tab.scriptMissing = true;
    });
    on('Page.javascriptDialogOpening', (p) => {
      tab.note(`showed ${p.type === 'alert' ? 'an' : 'a'} ${p.type} box: ${JSON.stringify(cut(String(p.message), 80))}`);
      void tab.send('Page.handleJavaScriptDialog', { accept: true, promptText: TYPED }).catch(() => {});
    });
    on('Page.fileChooserOpened', () => tab.note('opened a file picker'));
    off.push(
      cdp.on('Browser.downloadWillBegin', (p) => {
        if (tab.frames.has(p.frameId)) tab.note(`started a download: ${p.suggestedFilename}`);
      }),
    );
    // Libraries, styles and pictures load; anything that could act on a real server does not.
    on('Fetch.requestPaused', (p) => {
      const ok = p.request.method === 'GET' && /^(Script|Stylesheet|Font|Image|Media)$/.test(p.resourceType);
      if (!ok) tab.blocked++;
      void tab.send(ok ? 'Fetch.continueRequest' : 'Fetch.failRequest', ok ? { requestId: p.requestId } : { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    });
    await Promise.all([
      tab.send('Page.enable'),
      tab.send('Runtime.enable'),
      tab.send('Log.enable'),
      tab.send('Network.enable'),
      tab.send('Network.setBlockedURLs', { urls: ['ws://*', 'wss://*'] }),
      tab.send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] }),
      tab.send('Emulation.setFocusEmulationEnabled', { enabled: true }),
      tab.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }),
      tab.send('Page.setInterceptFileChooserDialog', { enabled: true }),
      tab.send('Page.addScriptToEvaluateOnNewDocument', { source: STUBS }),
      cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId, eventsEnabled: true }),
    ]);
    await tab.load(url);
    return tab;
  }

  private frames = new Set<string>();

  send<T = any>(m: string, p?: Record<string, unknown>, ms = 8_000): Promise<T> {
    return this.cdp.send<T>(m, p, this.sid, ms).catch((e: Error) => {
      // The browser answers input at once unless the page's own code never returns.
      throw m.startsWith('Input.') && /timed out/.test(e.message) ? new Froze('the page stopped responding') : e;
    });
  }

  private error(d: any): void {
    const text = String(d.exception?.description ?? d.exception?.value ?? d.text ?? 'error').split('\n')[0]!;
    // A blocked request is the walk's doing, not the page's.
    if (this.blocked && /fetch|network|XMLHttpRequest/i.test(text)) return;
    const s = `${cut(text, 160)}${d.lineNumber >= 0 && d.url ? ` (${String(d.url).split('/').pop()}, line ${d.lineNumber + 1})` : ''}`;
    if (!this.errors.includes(s)) this.errors.push(s);
  }
  private note(s: string): void {
    if (!this.notes.includes(s) && this.notes.length < 6) this.notes.push(s);
  }

  async load(url: string): Promise<void> {
    const loaded = this.cdp.waitFor('Page.loadEventFired', (_p, sid) => sid === this.sid, 12_000).catch(() => null);
    const nav = await this.send('Page.navigate', { url }, 15_000);
    this.frames.add(nav.frameId);
    await loaded;
    await this.probe(nav.frameId);
  }

  private async probe(frameId: string): Promise<void> {
    const { executionContextId } = await this.send('Page.createIsolatedWorld', { frameId, worldName: 'parmanu' });
    this.world = executionContextId;
    await this.run(PROBE);
  }

  /** Reloads in the same context, so what the page stored is still there. */
  async reload(url: string): Promise<void> {
    await this.load(url);
    await sleep(SETTLE);
  }

  private async run<T>(expression: string, ms = 8_000): Promise<T> {
    let r: any;
    try {
      r = await this.send('Runtime.evaluate', { expression, contextId: this.world, returnByValue: true, awaitPromise: true }, ms);
    } catch (e) {
      if (/timed out/.test((e as Error).message)) throw new Froze('the page stopped responding');
      throw e;
    }
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result?.value as T;
  }
  call<T>(fn: string, args: unknown[] = [], ms?: number): Promise<T> {
    return this.run<T>(`__look.${fn}(${args.map((x) => JSON.stringify(x)).join(',')})`, ms);
  }
  watch(maxMs: number, idle = false): Promise<Watched & { any: boolean }> {
    return this.call('watch', [maxMs, QUIET, idle], maxMs + 8_000);
  }

  async mouse(type: string, x: number, y: number, buttons = 0): Promise<void> {
    await this.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
  }
  async key(key: string, text: string, vk: number): Promise<void> {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: vk, text });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: vk });
  }

  async close(): Promise<void> {
    for (const f of this.off) f();
    await this.cdp.send('Target.disposeBrowserContext', { browserContextId: this.contextId }, undefined, 3_000).catch(() => {});
  }
}

interface Used {
  /** Set when the control could not be used: gone, disabled, or covered by something else. */
  skip?: 'gone' | 'disabled';
  covered?: string;
  did: string;
  w?: Watched & { any: boolean };
  notes: string[];
}

/** What the page changes by itself: all of it, and the part that only counts (a clock), whose format is still watched. */
interface Own {
  sels: string[];
  ticks: string[];
}
const NOTHING: Own = { sels: [], ticks: [] };

/** Uses one control and watches the page until it stops changing. */
async function use(tab: Tab, c: Control, watchMs: number, ignore: Own, typed = TYPED): Promise<Used> {
  const at = await tab.call<{ x: number; y: number; w: number; h: number; off: boolean; covered: string } | null>('at', [c.sel]);
  if (!at) return { skip: 'gone', did: '', notes: [] };
  if (at.off) return { skip: 'disabled', did: '', notes: [] };
  // Hover first: what the page does on hover is not what the click does.
  await tab.mouse('mouseMoved', at.x, at.y);
  await sleep(SETTLE);
  await tab.call('mark', [c.sel, ignore.sels, ignore.ticks]);
  const seen = tab.notes.length;
  let did = 'clicked';
  let covered = '';
  if (c.kind === 'canvas') {
    did = 'dragged across it with the mouse';
    const p = (fx: number, fy: number) => [at.x + (fx - 0.5) * Math.min(at.w, 700), at.y + (fy - 0.5) * Math.min(at.h, 500)] as const;
    const from = p(0.3, 0.35);
    await tab.mouse('mouseMoved', ...from);
    await tab.mouse('mousePressed', ...from, 1);
    for (const f of [0.1, 0.35, 0.6, 1]) await tab.mouse('mouseMoved', ...p(0.3 + 0.35 * f, 0.35 + 0.3 * f), 1);
    await tab.mouse('mouseReleased', ...p(0.65, 0.65));
  } else if (c.kind === 'select' || c.kind === 'range') {
    const v = await tab.call<string>('setValue', [c.sel]);
    if (!v) return { skip: 'gone', did: '', notes: [] };
    did = `set to ${v}`;
  } else if (c.kind === 'text') {
    const text = await typeInto(tab, c, typed);
    did = `typed ${JSON.stringify(text)} and pressed Enter`;
    await tab.key('Enter', '\r', 13);
  } else {
    covered = at.covered;
    await tab.mouse('mousePressed', at.x, at.y, 1);
    await tab.mouse('mouseReleased', at.x, at.y);
  }
  const w = await tab.watch(watchMs);
  return { did, w, notes: tab.notes.slice(seen), ...(covered ? { covered } : {}) };
}

async function typeInto(tab: Tab, c: Control, typed: string): Promise<string> {
  const type = await tab.call<string>('focus', [c.sel]);
  const text = type === 'number' ? '12' : type === 'email' ? 'look@test.dev' : type === 'url' ? 'https://test.dev' : typed;
  await tab.send('Input.insertText', { text });
  return text;
}

const list = (xs: number[]) => (xs.length > 14 ? `${xs.slice(0, 14).join(' ')} …` : xs.join(' '));
function order(xs: number[]): string {
  if (xs.every((x, i) => !i || x >= xs[i - 1]!)) return 'in ascending order, left to right';
  if (xs.every((x, i) => !i || x <= xs[i - 1]!)) return 'in descending order, left to right';
  return 'not in order';
}

function barsLine(w: Watched): string {
  if (!w.bars) return '';
  const { before, after } = w.bars;
  if (before.join() === after.join()) return `The ${after.length} bars did not move: heights ${list(after)} before and after`;
  return `The ${after.length} bars: heights were ${list(before)}; ${w.still ? 'at the end of the watch' : 'at the end'} ${list(after)} (${order(after)})`;
}

/** One change as text: what a person looking at the page would have seen. */
export function describeChange(c: Change & { textCount?: number }): string[] {
  const out: string[] = [];
  if (c.text.length) {
    const more = (c.textCount ?? c.text.length) - c.text.length;
    out.push(`text changed: ${c.text.map((t) => `"${t.from}" -> "${t.to}"`).join(', ')}${more > 0 ? ` and ${more} more` : ''}`);
  }
  if (c.addedCount) out.push(`${c.addedCount} element${c.addedCount > 1 ? 's' : ''} appeared${c.added.length ? `: ${c.added.map((t) => `"${cut(t, 40)}"`).join(', ')}` : ''}`);
  if (c.removedCount) out.push(`${c.removedCount} element${c.removedCount > 1 ? 's' : ''} disappeared${c.removed.length ? `: ${c.removed.map((t) => `"${cut(t, 40)}"`).join(', ')}` : ''}`);
  if (c.reordered) out.push('the same elements are now in a different order');
  if (c.canvas) out.push('the canvas drawing changed');
  if (c.nowDisabled.length) out.push(`now disabled: ${c.nowDisabled.slice(0, 5).join(', ')}`);
  if (c.nowEnabled.length) out.push(`now enabled: ${c.nowEnabled.slice(0, 5).join(', ')}`);
  if (c.values) out.push(`${c.values} other input value${c.values > 1 ? 's' : ''} changed`);
  if (c.resized) out.push(`${c.resized} element${c.resized > 1 ? 's' : ''} changed size`);
  // Things shift when something above them grows; colours follow a theme. Worth a line only when nothing else is.
  if (c.recoloured) out.push(`${c.recoloured} changed colour`);
  if (c.moved && !out.length) out.push(`${c.moved} elements moved`);
  return out;
}

function sentence(u: Used): string {
  const parts: string[] = [];
  const w = u.w!;
  if (u.covered) parts.push(`the click landed on ${u.covered}, which covers it`);
  parts.push(...u.notes);
  if (w.any) parts.push(...describeChange(w.change));
  if (!parts.length) return 'nothing visible changed';
  if (w.still) parts.push(`still changing when the watch ended after ${secs(w.watchedMs)}`);
  else if (w.lastMs > 900) parts.push(`stopped changing after ${secs(w.lastMs)}`);
  return parts.join('; ');
}

/** A button that has nothing to act on when the page has just loaded. */
const NEEDS_WORK = /undo|redo|reset|clear|stop|pause|resume|cancel|close|lap\b|[↶↷⟲⟳⏸⏹]/i;
/** A button that should stop what is running. */
const STOPS = /stop|pause|reset|cancel|clear|new|shuffle|restart|[⏸⏹❚]/i;

/** Little more than a new line of text: likely "please enter a name". */
const complained = (c: Change) => c.addedCount <= 2 && !c.removedCount && c.addedCount + c.text.length > 0;

const inert = (u: Used) => Boolean(u.w && !u.w.any && !u.notes.length);

/** A headless browser with a throwaway profile, closed again whatever happens. */
async function withBrowser<T>(bin: string, f: (cdp: Cdp) => Promise<T>): Promise<T> {
  const profileDir = mkdtempSync(join(tmpdir(), 'parmanu-look-'));
  let launched: Launched | null = null;
  let cdp: Cdp | null = null;
  try {
    launched = await launchBrowser({
      bin,
      profileDir,
      // Several pages run at once; none may be slowed down for being in the background.
      args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--mute-audio'],
    });
    cdp = await Cdp.connect(launched.wsUrl);
    return await f(cdp);
  } finally {
    if (cdp) await cdp.send('Browser.close', undefined, undefined, 2_000).catch(() => {});
    cdp?.close();
    launched?.kill();
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // the browser may still hold a file; the temp folder is cleaned by the system
    }
  }
}

/** Opens the page and uses every control. Throws only when the browser itself fails. */
export async function lookAt(o: LookOpts): Promise<LookResult> {
  const t0 = Date.now();
  return withBrowser(o.bin, (cdp) => walk(cdp, o, t0, t0 + (o.budgetMs ?? 75_000), o.watchMs ?? 12_000));
}

/** Opens the page once and returns its uncaught errors; nothing is clicked. Throws only when the browser itself fails. */
export async function loadErrors(bin: string, url: string): Promise<string[]> {
  return withBrowser(bin, async (cdp) => {
    let tab: Tab;
    try {
      tab = await Tab.open(cdp, url);
    } catch (e) {
      if (e instanceof Froze) return ['The page froze while loading: a loop in its script never ends'];
      throw e;
    }
    await sleep(SETTLE);
    // Without the library it needs a page is bound to throw; only an error in its own syntax still counts.
    return tab.scriptMissing ? tab.errors.filter((e) => /SyntaxError/.test(e)) : tab.errors;
  });
}

async function walk(cdp: Cdp, o: LookOpts, t0: number, stopAt: number, watchMs: number): Promise<LookResult> {
  const hard = new Map<string, string>();
  const bad = (what: string, when: string) => {
    if (!hard.has(what)) hard.set(what, when);
  };
  /** Runs one scenario on a fresh page; its errors are reported once, with the step that first caused them. */
  async function onPage<T>(when: string, f: (t: Tab) => Promise<T>): Promise<T | null> {
    if (Date.now() > stopAt) return null;
    let tab: Tab | null = null;
    try {
      tab = await Tab.open(cdp, o.url);
      const atLoad = tab.errors.length;
      for (const e of tab.errors) bad(`Uncaught error: ${e}`, 'when the page loads');
      await sleep(SETTLE);
      const r = await f(tab);
      for (const e of tab.errors.slice(atLoad)) bad(`Uncaught error: ${e}`, when);
      return r;
    } catch (e) {
      for (const x of tab?.errors ?? []) bad(`Uncaught error: ${x}`, when);
      if (e instanceof Froze) bad('The page froze and stopped responding', when);
      return null;
    } finally {
      await tab?.close();
    }
  }
  const lanes = o.lanes ?? 6;
  async function each<A, B>(xs: A[], f: (x: A) => Promise<B>): Promise<B[]> {
    const out: B[] = new Array(xs.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(lanes, xs.length) }, async () => {
        while (next < xs.length) {
          const i = next++;
          out[i] = await f(xs[i]!);
        }
      }),
    );
    return out;
  }

  interface First {
    page: { text: string; blank: boolean; title: string; wide: number; canvases: string[]; bars: number };
    controls: Control[];
    idle: Watched & { any: boolean };
    notes: string[];
  }
  const first = await onPage<First>('while nothing was being used', async (t) => {
    const page = await t.call<First['page']>('page');
    const controls = await t.call<Control[]>('controls');
    await t.call('mark', [null, [], []]);
    const idle = await t.watch(2_600, true);
    return { page, controls, idle, notes: t.notes };
  });
  const lines: string[] = [];
  const finish = (dead: string[], n: number): LookResult => {
    const h = [...hard].map(([what, when]) => `${what}, ${when}`);
    return { report: [...h.map((x) => `- ${x}`), ...lines].join('\n'), hard: h, dead, controls: n, ms: Date.now() - t0 };
  };
  if (!first) return finish([], 0);

  if (first.page.blank) bad('The page is blank', 'after it loads');
  for (const j of first.idle.junk) bad(`The page shows "${j}"`, 'when it loads');
  lines.push(`- The page shows: "${cut(first.page.text, 160)}"${first.page.canvases.length ? `, canvas ${first.page.canvases.slice(0, 3).join(', ')} px` : ''}`);
  for (const n of first.notes) lines.push(`- On load it ${n}`);
  if (first.page.wide > 4) lines.push(`- The page is ${first.page.wide} px wider than a 1280 px window, so it scrolls sideways`);
  const ownMotion = first.idle.any && first.idle.still;
  // What the page changes by itself is not the work of the control being tried.
  const ignore: Own = ownMotion ? first.idle.change : NOTHING;
  if (ownMotion) lines.push(`- With nothing clicked it keeps changing by itself: ${describeChange(first.idle.change).join('; ') || 'its picture'}`);

  const max = o.maxControls ?? 16;
  const controls = first.controls.slice(0, max);
  const usable = controls.filter((c) => !c.disabled);
  const texts = controls.filter((c) => c.kind === 'text' && !c.disabled);

  // Pass 1: each control on its own, on a fresh page.
  const name = (c: Control) => `${c.label}${c.alike > 1 ? ` (1 of ${c.alike} alike)` : ''}`;
  const solo = new Map<Control, Used | null>();
  const kept = new Map<Control, boolean>();
  await each(usable, async (c) => {
    const u = await onPage(`after using ${c.label}`, async (t) => {
      const r = await use(t, c, watchMs, ignore);
      for (const j of r.w?.junk ?? []) bad(`The page shows "${j}"`, `after using ${c.label}`);
      if (c.kind === 'text' && r.w?.change.added.some((x) => x.includes(TYPED))) {
        await t.reload(o.url);
        kept.set(c, await t.call<boolean>('shows', [TYPED]));
      }
      return r;
    });
    solo.set(c, u);
  });

  // Pass 2: buttons that did nothing, or only complained, may want the form filled in first.
  const filled = new Map<Control, Used>();
  const buttons = controls.filter((c) => c.kind === 'click');
  if (texts.length) {
    const again = buttons.filter((c) => {
      const u = solo.get(c);
      return c.disabled || (u?.w && (inert(u) || u.notes.some((n) => n.startsWith('showed an alert')) || complained(u.w.change)) && !u.w.still);
    });
    await each(again.slice(0, 8), async (c) => {
      const u = await onPage(`after filling in the text boxes and using ${c.label}`, async (t) => {
        for (const x of texts.slice(0, 6)) if (!x.filled) await typeInto(t, x, TYPED);
        const r = await use(t, c, Math.min(watchMs, 5_000), ignore);
        for (const j of r.w?.junk ?? []) bad(`The page shows "${j}"`, `after filling in the text boxes and using ${c.label}`);
        if (r.w && r.w.change.added.some((a) => a.includes(TYPED))) {
          await t.reload(o.url);
          kept.set(c, await t.call<boolean>('shows', [TYPED]));
        }
        return r;
      });
      if (u?.w) filled.set(c, u);
    });
  }

  // Pass 3: with something running (a sort, a timer), use the other buttons: does Pause stop it, does Start go on?
  const starters = usable.filter((c) => c.kind === 'click' && (solo.get(c)?.w?.still || (solo.get(c)?.w?.lastMs ?? 0) > 2_000)).slice(0, 2);
  const runs: Array<{ s: Control | null; x: Control }> = [];
  for (const s of starters.length ? starters : ownMotion ? [null] : []) {
    const others = buttons.filter((x) => x !== s && !starters.includes(x));
    for (const x of [...(s ? [s] : []), ...others].slice(0, 7)) runs.push({ s, x });
  }
  const during = await each(runs, ({ s, x }) =>
    onPage(s ? `after ${s.label} and then ${x.label}` : `after using ${x.label}`, async (t) => {
      if (s) {
        await use(t, s, 700, ignore);
      }
      const label = await t.call<Control[]>('controls').then((cs) => cs.find((c) => c.sel === x.sel)?.label ?? x.label);
      const u = await use(t, x, 3_500, s ? ignore : NOTHING);
      if (u.skip) return { u, label };
      if (u.w!.still || !s) return { u, label };
      // It stopped. Going on: the first button when it can be used, else the same one again.
      const on = s !== x && !(await t.call<{ off: boolean } | null>('at', [s.sel]))?.off ? s : x;
      const v = await use(t, on, 3_000, ignore);
      return { u, label, v, on };
    }),
  );

  // The report, one line per control.
  const dead: string[] = [];
  const running = new Map<Control, string[]>();
  const livedWhileRunning = new Set<Control>();
  const said = new Map<string, string>();
  during.forEach((r, i) => {
    const { s, x } = runs[i]!;
    if (!r || r.u.skip) return;
    // On a moving page something always changes; it is this button's doing when the motion stops or something new appears.
    if (!r.u.w!.still || r.u.w!.change.addedCount || r.u.notes.length) livedWhileRunning.add(x);
    const how = s ? `while ${s.label} was running, ${s === x ? `clicked it again${r.label !== x.label ? ` (now ${r.label})` : ''}` : 'clicked'}` : 'on the running page, clicked';
    // A sound switch or a second timer has no business stopping the first one.
    if (r.u.w!.still && s !== x && !STOPS.test(r.label)) return;
    let line: string;
    if (r.u.w!.still) {
      line = `${how}: it did NOT stop; the page kept changing`;
      if (s && (s === x || /stop|pause|[⏸⏹❚]/i.test(r.label))) dead.push(`${line[0]!.toUpperCase()}${line.slice(1)}${s === x ? '' : ` (${r.label})`}`);
    }
    else {
      line = `${how}: the page stopped changing after ${secs(r.u.w!.lastMs)}`;
      if (r.v?.w) {
        const t = r.v.w.change.text[0];
        line += r.v.w.any ? `; then ${r.on!.label}: ${r.v.w.still || r.v.w.lastMs > 900 ? 'it went on' : 'one change'}${t ? ` ("${t.from}" -> "${t.to}")` : ''}` : `; then ${r.on!.label}: nothing happened, it did not go on`;
      }
    }
    const extra = r.u.notes.length ? ` (${r.u.notes.join('; ')})` : '';
    const first = said.get(line + extra);
    if (!first) said.set(line + extra, x.label);
    running.set(x, [...(running.get(x) ?? []), first ? `while ${s?.label ?? 'the page'} was running: the same as ${first}` : line + extra]);
  });
  for (const c of controls) {
    const out: string[] = [];
    const u = solo.get(c);
    if (c.disabled) out.push('disabled when the page loads');
    else if (u === null || u === undefined) out.push(Date.now() > stopAt ? 'not tried: out of time' : 'the page did not survive this');
    else if (u.skip) continue;
    else {
      out.push(`${u.did}: ${sentence(u)}${c.chosen && inert(u) ? ' (it was already the chosen one)' : ''}`);
      const b = barsLine(u.w!);
      if (b && (u.w!.lastMs > 900 || u.w!.still)) out.push(b);
      // A sort that is over between two pictures showed nobody how it sorts.
      else if (b && /sort|start|play|run\b|visuali/i.test(c.label) && u.w!.bars!.before.join() !== u.w!.bars!.after.join()) out.push(`${b}. This happened in one step: nothing in between was visible`);
    }
    const f = filled.get(c);
    const same = f && u?.w && describeChange(f.w!.change).join() === describeChange(u.w.change).join() && f.notes.join() === u.notes.join();
    if (f && !same) out.push(`with the text boxes filled in first: ${sentence(f)}`);
    if (kept.has(c)) out.push(kept.get(c) ? `after a reload "${TYPED}" was still there` : `after a reload "${TYPED}" was GONE`);
    out.push(...(running.get(c) ?? []));
    lines.push(`- ${name(c)}: ${out.join('. ')}`);
    const didNothing = u?.w && inert(u) && !(f && !inert(f)) && !livedWhileRunning.has(c);
    if (didNothing && c.kind === 'click' && !c.chosen && !NEEDS_WORK.test(c.label)) dead.push(c.label);
  }
  if (first.controls.length > max) lines.push(`- ${first.controls.length - max} more controls were not tried`);
  return finish(dead, controls.length);
}
