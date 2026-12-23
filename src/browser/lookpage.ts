/**
 * The code the page walk (look.ts) runs inside the page.
 *
 * PROBE runs in an isolated world: it sees the page's DOM, but shares no JavaScript names with it, so nothing the page
 * defines can break it. STUBS runs in the page's own world before its scripts, and keeps the walk away from the user's
 * clipboard, printer and other windows. Both are plain browser JavaScript, kept as text.
 */

/** Everything the walk needs to know about one control, found on the freshly loaded page. */
export interface Control {
  sel: string;
  /** What to do with it. */
  kind: 'click' | 'toggle' | 'select' | 'range' | 'text' | 'canvas';
  /** How the report names it: button "Start". */
  label: string;
  disabled: boolean;
  /** How many controls on the page look the same (only the first is tried). */
  alike: number;
  /** The tab or tool that is already the chosen one when the page loads; clicking it rightly does nothing. */
  chosen?: boolean;
  /** For text inputs: already filled in at load. */
  filled?: boolean;
}

/** What changed on the page between two moments. */
export interface Change {
  text: Array<{ from: string; to: string }>;
  added: string[];
  addedCount: number;
  removed: string[];
  removedCount: number;
  /** Redrawn elements that are all still there but in another order: a shuffle, a sort. */
  reordered: number;
  resized: number;
  moved: number;
  recoloured: number;
  values: number;
  canvas: number;
  nowDisabled: string[];
  nowEnabled: string[];
  /** Selectors of every element whose text, look or drawing changed: the page's own motion, when nothing was clicked. */
  sels: string[];
  /** Those of them where only the digits of the text changed: a clock, a counter. Any other change is not theirs. */
  ticks: string[];
}

export interface Bars {
  before: number[];
  after: number[];
}

export interface Watched {
  /** When the last change was seen, in ms after the action. */
  lastMs: number;
  /** Still changing when the watch ended. */
  still: boolean;
  watchedMs: number;
  steps: number;
  change: Change;
  bars: Bars | null;
  /** Visible text no user should see: NaN, undefined, [object Object]. */
  junk: string[];
}

export const STUBS = String.raw`(() => {
  const say = (what) => { try { console.debug('__look__' + what); } catch {} };
  try {
    const clip = { writeText: async (t) => say('copied ' + JSON.stringify(String(t).slice(0, 60)) + ' to the clipboard'), write: async () => say('copied something to the clipboard'), readText: async () => '', read: async () => [] };
    Object.defineProperty(navigator, 'clipboard', { get: () => clip, configurable: true });
    const exec = document.execCommand.bind(document);
    document.execCommand = (c, ...r) => (/^(copy|cut|paste)$/i.test(c) ? (say('copied something to the clipboard'), true) : exec(c, ...r));
  } catch {}
  window.print = () => say('opened the print dialog');
  window.open = (u) => { say('opened a new window (' + String(u || '').slice(0, 80) + ')'); return null; };
})()`;

export const PROBE = String.raw`(() => {
  const MAX = 4000;
  const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const s = getComputedStyle(e);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.01;
  };
  const selOf = (e) => {
    const parts = [];
    for (let n = e; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (n.id && document.querySelectorAll('#' + CSS.escape(n.id)).length === 1) { parts.unshift('#' + CSS.escape(n.id)); return parts.join(' > '); }
      let i = 1;
      for (let p = n.previousElementSibling; p; p = p.previousElementSibling) if (p.tagName === n.tagName) i++;
      parts.unshift(n.tagName.toLowerCase() + ':nth-of-type(' + i + ')');
    }
    return ['body', ...parts].join(' > ');
  };
  const nameOf = (e) => {
    const tag = e.tagName;
    const lab = e.labels && e.labels[0] ? clean(e.labels[0].textContent, 40) : '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) && !/^(button|submit|reset)$/.test(e.type)) return clean(e.getAttribute('aria-label') || lab || e.placeholder || e.name || e.id || e.title, 40);
    return clean(e.innerText || e.value || e.getAttribute('aria-label') || e.title || e.id || e.textContent, 40);
  };
  const isOff = (e) => Boolean(e.disabled) || e.getAttribute('aria-disabled') === 'true';
  const isChosen = (e) => ['aria-pressed', 'aria-selected', 'aria-current'].some((k) => /^(true|page)$/.test(e.getAttribute(k) || '')) || /(^|[\s_-])(active|selected|current|checked)($|\s)/.test(e.getAttribute('class') || '');
  const kindOf = (e) => {
    const t = e.tagName;
    if (t === 'CANVAS') return 'canvas';
    if (t === 'SELECT') return 'select';
    if (t === 'TEXTAREA' || (e.isContentEditable && !e.closest('button'))) return 'text';
    if (t === 'INPUT') {
      if (/^(checkbox|radio)$/.test(e.type)) return 'toggle';
      if (/^(range|color|date|time|month|week|datetime-local)$/.test(e.type)) return 'range';
      if (/^(button|submit|reset|image)$/.test(e.type)) return 'click';
      return 'text';
    }
    return 'click';
  };
  const wordOf = (e, kind) => {
    const t = e.tagName;
    if (kind === 'canvas') return 'canvas';
    if (kind === 'select') return 'dropdown';
    if (kind === 'text') return 'text box';
    if (kind === 'toggle') return e.type;
    if (kind === 'range') return e.type === 'range' ? 'slider' : e.type + ' input';
    if (t === 'BUTTON' || t === 'INPUT' || e.getAttribute('role') === 'button') return 'button';
    if (t === 'A') return 'link';
    return t.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + clean(e.className, 30).split(' ')[0] : '');
  };
  const labelOf = (e) => {
    const kind = kindOf(e);
    const n = nameOf(e);
    return wordOf(e, kind) + (n ? ' "' + n + '"' : e.id ? ' #' + e.id : '');
  };

  const controls = () => {
    const q = 'button,[role=button],[role=tab],input:not([type=hidden]):not([type=file]),select,textarea,summary,[onclick],[contenteditable=true],[contenteditable=""],a[href],canvas';
    const seen = new Map();
    for (const e of document.querySelectorAll(q)) {
      if (!visible(e) || e.readOnly) continue;
      if (e.tagName === 'A' && !/^(#|javascript:)/i.test(e.getAttribute('href') || '')) continue;
      const kind = kindOf(e);
      const cls = typeof e.className === 'string' ? e.className.split(' ')[0] : '';
      const sig = [e.tagName, e.type || '', cls, e.parentElement ? e.parentElement.tagName + '.' + String(e.parentElement.className) : ''].join('|');
      if (!seen.has(sig)) seen.set(sig, []);
      seen.get(sig).push({ sel: selOf(e), kind, label: labelOf(e), disabled: isOff(e), chosen: isChosen(e), alike: 1, filled: kind === 'text' ? Boolean(e.value || e.textContent) : undefined, order: 0, e });
    }
    const out = [];
    const all = [...document.querySelectorAll(q)];
    for (const group of seen.values()) {
      // The same button on every row, or many of a kind (cells, swatches): the first one stands for them.
      const names = new Map();
      for (const c of group) names.set(c.label, [...(names.get(c.label) || []), c]);
      const distinct = [...names.values()].map((g) => ({ ...g[0], alike: g.length }));
      if (distinct.length > (group[0].e.tagName === 'BUTTON' ? 10 : 4)) out.push({ ...distinct[0], alike: group.length });
      else out.push(...distinct);
    }
    for (const c of out) { c.order = all.indexOf(c.e); delete c.e; }
    return out.sort((a, b) => a.order - b.order);
  };

  const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return s.length + ':' + h; };
  const ownText = (e) => { let t = ''; for (const n of e.childNodes) if (n.nodeType === 3) t += n.data; return clean(t, 200); };
  // "102" says little; "Comparisons: 102" says what it counts.
  const around = (e, t) => {
    const p = e.parentElement;
    if (!p || p === document.body || e.tagName === 'BUTTON') return t;
    return clean([...p.childNodes].filter((n) => n === e || n.nodeName !== 'BUTTON').map((n) => n.textContent).join(' '), 200);
  };
  const snap = () => {
    const m = new Map();
    let n = 0;
    for (const e of document.body ? document.body.querySelectorAll('*') : []) {
      if (/^(SCRIPT|STYLE|OPTION|BR)$/.test(e.tagName)) continue;
      if (++n > MAX) break;
      const r = e.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      const s = getComputedStyle(e);
      if (s.visibility === 'hidden' || Number(s.opacity) <= 0.01) continue;
      const t = ownText(e);
      let d = '';
      if (e.tagName === 'CANVAS') { try { d = hash(e.toDataURL()); } catch { d = 'unreadable'; } }
      m.set(e, {
        t, full: clean(e.textContent, 120), ctx: t && t.length < 14 ? around(e, t) : t,
        w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), b: Math.round(r.bottom),
        c: s.backgroundColor + s.backgroundImage.slice(0, 80) + s.color + s.borderTopColor + s.fill + s.stroke + s.opacity + s.textDecorationLine,
        v: /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) ? String(e.type === 'checkbox' || e.type === 'radio' ? e.checked : e.value) : e.tagName === 'path' || e.tagName === 'polyline' ? hash(e.getAttribute('d') || e.getAttribute('points') || '') : '',
        off: isOff(e), d, i: n,
      });
    }
    return m;
  };

  // The text without its numbers: "10:59:59" and "11:00:00" are the same clock, "11:00:00 PM" is another format.
  const shape = (t) => t.replace(/\d+/g, '#');

  // own: the control that was used; its own hover, focus and pressed look says nothing. skip: what moves by itself.
  const diff = (A, B, own, skip) => {
    const c = { text: [], added: [], addedCount: 0, removed: [], removedCount: 0, reordered: 0, resized: 0, moved: 0, recoloured: 0, values: 0, canvas: 0, nowDisabled: [], nowEnabled: [], sels: [], ticks: [] };
    const texts = new Set(), fresh = [];
    for (const [e, b] of B) {
      const a = A.get(e);
      if (skip.has(e) && !(a && ticks.has(e) && shape(a.t) !== shape(b.t))) continue;
      if (!a) { fresh.push([e, b]); continue; }
      let hit = false;
      if (a.t !== b.t) {
        hit = true;
        const useCtx = a.ctx.length <= 60 && b.ctx.length <= 60 && a.ctx !== b.ctx;
        const from = (useCtx ? a.ctx : a.t).slice(0, 60), to = (useCtx ? b.ctx : b.t).slice(0, 60);
        if (!texts.has(from + '>' + to)) { texts.add(from + '>' + to); c.text.push({ from, to }); }
      }
      if (a.off !== b.off) { hit = true; (b.off ? c.nowDisabled : c.nowEnabled).push(labelOf(e)); }
      if (a.d !== b.d) { hit = true; c.canvas++; }
      if (e !== own && a.v !== b.v) { hit = true; c.values++; }
      if (e !== own && !(own && own.contains(e))) {
        if (a.w !== b.w || a.h !== b.h) c.resized++;
        else if (a.x !== b.x || a.y !== b.y) c.moved++;
        if (a.c !== b.c) { c.recoloured++; hit = true; }
        if (a.w !== b.w || a.h !== b.h || a.x !== b.x || a.y !== b.y) hit = true;
      }
      if (hit) { const s = selOf(e); c.sels.push(s); if (a.t !== b.t && shape(a.t) === shape(b.t) && a.c === b.c && a.d === b.d) c.ticks.push(s); }
    }
    // Many apps redraw a whole list for one new row. An element that went and came back the same did not change.
    const key = (e, s) => e.tagName + '|' + s.full + '|' + s.c + '|' + s.v + '|' + s.h;
    const gone = new Map();
    for (const [e, a] of A) if (!B.has(e) && !skip.has(e)) { const k = key(e, a); gone.set(k, [...(gone.get(k) || []), a]); }
    const was = [];
    for (const [e, b] of fresh) {
      const same = gone.get(key(e, b));
      if (same && same.length) { was.push(same.shift().i); continue; }
      c.addedCount++;
      const t = e.children.length === 0 ? clean(e.textContent, 60) : b.t.slice(0, 60);
      if (t && !texts.has(t) && c.added.length < 6) { texts.add(t); c.added.push(t); }
    }
    // Elements come in document order, so a matched one that comes before its predecessor has changed places.
    for (let i = 1; i < was.length; i++) if (was[i] < was[i - 1]) c.reordered++;
    for (const xs of gone.values()) for (const a of xs) { c.removedCount++; if (a.t && c.removed.length < 4 && !c.removed.includes(a.t.slice(0, 60))) c.removed.push(a.t.slice(0, 60)); }
    c.sels = c.sels.slice(0, 400);
    c.ticks = c.ticks.slice(0, 400);
    c.textCount = c.text.length;
    c.text = c.text.slice(0, 5);
    return c;
  };
  const any = (c) => c.text.length + c.addedCount + c.removedCount + c.reordered + c.resized + c.moved + c.recoloured + c.values + c.canvas + c.nowDisabled.length + c.nowEnabled.length > 0;
  // A cheap signature of a snapshot, to see whether the page is still changing.
  const sign = (S, own, skip) => {
    let h = 5381;
    for (const [e, s] of S) {
      if (skip.has(e) && !ticks.has(e)) continue;
      const k = skip.has(e) ? shape(s.t) : e === own ? s.t + s.off : s.t + s.w + ',' + s.h + ',' + s.x + ',' + s.y + s.c + s.v + s.off + s.d;
      for (let i = 0; i < k.length; i++) h = ((h * 33) ^ k.charCodeAt(i)) >>> 0;
    }
    return S.size + ':' + h;
  };

  // A row of same-width elements of different heights standing on one line: the bars of a chart or a sort.
  const barsIn = (S) => {
    const groups = new Map();
    for (const [e, s] of S) {
      if (s.h < 1 || s.w < 1 || /^(rect)$/i.test(e.tagName) === false && e.children.length > 3) continue;
      const cls = (e.getAttribute('class') || '').trim().split(/\s+/)[0];
      const k = e.tagName + '.' + cls + '|' + s.b;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(s);
    }
    let best = null;
    for (const g of groups.values()) {
      if (g.length < 5) continue;
      const w = g.map((s) => s.w), h = g.map((s) => s.h);
      if (Math.max(...w) - Math.min(...w) > 3 || new Set(h).size < 4 || Math.max(...h) < Math.min(...h) * 1.5) continue;
      if (!best || g.length > best.length) best = g;
    }
    return best ? [...best].sort((a, b) => a.x - b.x).map((s) => s.h) : null;
  };

  const junk = () => {
    const out = new Set();
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const p = n.parentElement;
      if (!p || p.closest('script,style,code,pre,textarea,[contenteditable]') || !visible(p)) continue;
      if (/(^|[^A-Za-z])NaN($|[^A-Za-z])|\[object Object\]|^\s*undefined\s*$|: undefined\b|\bInfinity%?\s*$/.test(n.data)) out.add(clean(p.textContent, 60));
    }
    return [...out].slice(0, 4);
  };

  let base = null, own = null, skip = new Set(), ticks = new Set();
  const tick = (ms) => new Promise((r) => setTimeout(r, ms));
  const native = (e, v) => {
    const p = e.tagName === 'SELECT' ? HTMLSelectElement.prototype : e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(p, 'value').set.call(e, v);
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  };
  globalThis.__look = {
    controls,
    junk,
    page: () => {
      const S = snap();
      const text = clean(document.body ? document.body.innerText : '', 300);
      let shown = 0;
      for (const [e] of S) if (/^(CANVAS|IMG|SVG|INPUT|BUTTON|VIDEO)$/i.test(e.tagName)) shown++;
      const bars = barsIn(S);
      return { text, blank: !text && shown === 0, title: document.title, wide: document.documentElement.scrollWidth - innerWidth,
        canvases: [...document.querySelectorAll('canvas')].filter(visible).map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); }), bars: bars ? bars.length : 0 };
    },
    // Where to press, after scrolling there; covered: what a click would hit instead.
    at: (sel) => {
      const e = document.querySelector(sel);
      if (!e || !visible(e)) return null;
      e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = e.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y);
      const ok = !top || top === e || e.contains(top) || top.contains(e) || (e.labels && [...e.labels].some((l) => l.contains(top)));
      return { x, y, w: r.width, h: r.height, off: isOff(e), covered: ok ? '' : labelOf(top) || top.tagName.toLowerCase() };
    },
    // Remember the page as it is now; watch() compares with it.
    mark: (sel, skipSels, tickSels) => {
      own = sel ? document.querySelector(sel) : null;
      skip = new Set();
      for (const s of skipSels || []) { try { const e = document.querySelector(s); if (e) skip.add(e); } catch {} }
      ticks = new Set();
      for (const s of tickSels || []) { try { const e = document.querySelector(s); if (e) ticks.add(e); } catch {} }
      base = snap();
      return true;
    },
    setValue: (sel) => {
      const e = document.querySelector(sel);
      if (!e) return '';
      if (e.tagName === 'SELECT') {
        const o = [...e.options].find((o) => !o.disabled && o.value !== e.value);
        if (!o) return '';
        native(e, o.value);
        return clean(o.textContent, 30);
      }
      if (e.type === 'range') { const lo = Number(e.min || 0), hi = Number(e.max || 100); native(e, String(Number(e.value) > (lo + hi) / 2 ? lo : hi)); return e.value; }
      if (e.type === 'color') { native(e, '#3366cc'); return e.value; }
      return '';
    },
    // Focuses an empty or filled text box and selects what is in it, so typing replaces it.
    focus: (sel) => {
      const e = document.querySelector(sel);
      if (!e) return '';
      e.focus();
      if (e.select) { try { e.select(); } catch {} }
      return e.type || 'text';
    },
    shows: (t) => {
      if (document.body.innerText.includes(t)) return true;
      return [...document.querySelectorAll('input,textarea')].some((e) => visible(e) && String(e.value).includes(t));
    },
    texts: () => clean(document.body.innerText, 4000),
    // idle: nothing was used, so every element that changes on the way is the page's own, even one that ends as it began.
    watch: async (maxMs, quietMs, idle) => {
      const seen = new Set(), loose = new Set();
      const t0 = performance.now();
      let prev = sign(base, own, skip), last = 0, steps = 0, S = base;
      for (;;) {
        await tick(100);
        const before = S;
        S = snap();
        if (idle) {
          const d = diff(before, S, null, skip);
          for (const s of d.sels) { seen.add(s); if (!d.ticks.includes(s)) loose.add(s); }
        }
        const now = performance.now() - t0;
        const s = sign(S, own, skip);
        if (s !== prev) { last = now; steps++; prev = s; }
        if (now - last > quietMs || now > maxMs) {
          const change = diff(base, S, own, skip);
          if (idle) {
            change.sels = [...seen].slice(0, 400);
            change.ticks = change.sels.filter((s) => !loose.has(s));
          }
          const b0 = barsIn(base), b1 = barsIn(S);
          return { lastMs: Math.round(last), still: now - last <= quietMs, watchedMs: Math.round(now), steps, change, any: any(change) || seen.size > 0, bars: b0 && b1 ? { before: b0, after: b1 } : null, junk: junk() };
        }
      }
    },
  };
  return true;
})()`;
