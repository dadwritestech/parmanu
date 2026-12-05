/** Terminal display width of text: ANSI escapes take no columns, wide (CJK, emoji) graphemes take two. */

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_AT = /^(?:\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))/;
export const RESET = '\x1b[0m';
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '');
}

function wideCode(c: number): boolean {
  return (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0x303e) ||
    (c >= 0x3041 && c <= 0x33ff) ||
    (c >= 0x3400 && c <= 0x4dbf) ||
    (c >= 0x4e00 && c <= 0x9fff) ||
    (c >= 0xa000 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x1f300 && c <= 0x1f64f) ||
    (c >= 0x1f680 && c <= 0x1f6ff) ||
    (c >= 0x1f900 && c <= 0x1f9ff) ||
    (c >= 0x20000 && c <= 0x3fffd)
  );
}

function zeroCode(c: number): boolean {
  return (
    c < 0x20 ||
    (c >= 0x7f && c < 0xa0) ||
    (c >= 0x300 && c <= 0x36f) ||
    c === 0x200b ||
    c === 0x200c ||
    c === 0x200d ||
    (c >= 0xfe00 && c <= 0xfe0f)
  );
}

/** Columns one grapheme cluster takes. */
export function graphemeWidth(g: string): number {
  const first = g.codePointAt(0) ?? 0;
  if (zeroCode(first)) return 0;
  if (g.includes('\uFE0F') || wideCode(first)) return 2;
  return 1;
}

export function width(s: string): number {
  let w = 0;
  for (const { segment } of segmenter.segment(stripAnsi(s))) w += graphemeWidth(segment);
  return w;
}

interface Token {
  esc: boolean;
  text: string;
}

/** Splits s into ANSI escapes and grapheme clusters, in order. */
function tokens(s: string): Token[] {
  const out: Token[] = [];
  let plain = '';
  const flush = () => {
    for (const { segment } of segmenter.segment(plain)) out.push({ esc: false, text: segment });
    plain = '';
  };
  let i = 0;
  while (i < s.length) {
    if (s[i] === '\x1b') {
      const m = ANSI_AT.exec(s.slice(i));
      if (m) {
        flush();
        out.push({ esc: true, text: m[0] });
        i += m[0].length;
        continue;
      }
    }
    plain += s[i];
    i++;
  }
  flush();
  return out;
}

/** Cuts s to at most max columns, ending with the ellipsis when cut. Styles are reset before the ellipsis. */
export function truncate(s: string, max: number, ellipsis = '…'): string {
  if (width(s) <= max) return s;
  const room = max - width(ellipsis);
  if (room < 0) return '';
  let w = 0;
  let out = '';
  for (const t of tokens(s)) {
    if (t.esc) {
      out += t.text;
      continue;
    }
    const gw = graphemeWidth(t.text);
    if (w + gw > room) break;
    out += t.text;
    w += gw;
  }
  return out + RESET + ellipsis;
}

/** Pads s with spaces to exactly n columns, cutting it when it is wider. */
export function pad(s: string, n: number): string {
  const w = width(s);
  if (w > n) return truncate(s, n);
  return s + ' '.repeat(n - w);
}

/**
 * Wraps one line (no newlines) into lines of at most max columns. Breaks at the last space that fits, or inside a
 * word that is longer than a line. A style still open at a break is closed there and reopened on the next line.
 */
export function wrap(s: string, max: number): string[] {
  if (max < 1 || width(s) <= max) return [s];
  const lines: string[] = [];
  let cur: Token[] = [];
  let curW = 0;
  let style = '';
  const emit = (ts: Token[], open: string) => {
    const text = ts.map((t) => t.text).join('');
    lines.push(open ? text + RESET : text);
  };
  for (const t of tokens(s)) {
    if (t.esc) {
      cur.push(t);
      style = t.text === RESET || t.text === '\x1b[m' ? '' : style + t.text;
      continue;
    }
    const gw = graphemeWidth(t.text);
    if (curW + gw > max) {
      if (t.text === ' ') {
        emit(cur, style);
        cur = style ? [{ esc: true, text: style }] : [];
        curW = 0;
        continue;
      }
      let sp = -1;
      for (let i = cur.length - 1; i >= 0; i--) {
        if (!cur[i]!.esc && cur[i]!.text === ' ') {
          sp = i;
          break;
        }
      }
      const head = sp > 0 ? cur.slice(0, sp) : cur;
      const tail = sp > 0 ? cur.slice(sp + 1) : [];
      const styleAtBreak = style;
      emit(head, styleAtBreak);
      cur = [...(styleAtBreak ? [{ esc: true, text: styleAtBreak }] : []), ...tail];
      curW = tail.reduce((n, x) => n + (x.esc ? 0 : graphemeWidth(x.text)), 0);
    }
    cur.push(t);
    curW += gw;
  }
  if (cur.some((t) => !t.esc)) lines.push(cur.map((t) => t.text).join(''));
  return lines;
}
