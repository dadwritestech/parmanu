/** Decodes terminal input bytes into keys: CSI and SS3 sequences, modifiers, kitty `u` codes, bracketed paste. */

export interface Key {
  /** 'a', 'enter', 'up', 'f5', 'paste', ... For printable input, the character itself. */
  name: string;
  /** The text the key types: the character, or the pasted text for 'paste'. */
  text?: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
}

/** 'ctrl+shift+up', 'alt+b', 'enter': a stable id for bindings. */
export function keyId(k: Key): string {
  return [k.ctrl && 'ctrl', k.alt && 'alt', k.shift && 'shift', k.name].filter(Boolean).join('+');
}

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

const CSI_FINAL: Record<string, string> = {
  A: 'up',
  B: 'down',
  C: 'right',
  D: 'left',
  H: 'home',
  F: 'end',
  Z: 'tab',
  P: 'f1',
  Q: 'f2',
  R: 'f3',
  S: 'f4',
};

const TILDE: Record<number, string> = {
  1: 'home',
  2: 'insert',
  3: 'delete',
  4: 'end',
  5: 'pageup',
  6: 'pagedown',
  7: 'home',
  8: 'end',
  15: 'f5',
  17: 'f6',
  18: 'f7',
  19: 'f8',
  20: 'f9',
  21: 'f10',
  23: 'f11',
  24: 'f12',
};

/** xterm modifier parameter: 1 + (shift 1 | alt 2 | ctrl 4). */
function mods(m: number): Pick<Key, 'ctrl' | 'alt' | 'shift'> {
  const b = Math.max(0, m - 1);
  const out: Pick<Key, 'ctrl' | 'alt' | 'shift'> = {};
  if (b & 1) out.shift = true;
  if (b & 2) out.alt = true;
  if (b & 4) out.ctrl = true;
  return out;
}

/** A key for one character code, as typed (kitty `u` codes and plain bytes). */
function charKey(code: number): Key {
  if (code === 13) return { name: 'enter' };
  if (code === 9) return { name: 'tab' };
  if (code === 27) return { name: 'escape' };
  if (code === 127 || code === 8) return { name: 'backspace' };
  if (code === 32) return { name: 'space', text: ' ' };
  const ch = String.fromCodePoint(code);
  return { name: ch.toLowerCase(), text: ch };
}

/** One byte or character outside an escape sequence. */
function plainKey(ch: string): Key {
  const c = ch.codePointAt(0)!;
  if (ch === '\r') return { name: 'enter' };
  if (ch === '\n') return { name: 'enter', ctrl: true };
  if (ch === '\t') return { name: 'tab' };
  if (ch === '\x7f') return { name: 'backspace' };
  if (ch === '\b') return { name: 'backspace', ctrl: true };
  if (ch === '\x00') return { name: 'space', ctrl: true };
  if (c >= 1 && c <= 26) return { name: String.fromCharCode(c + 96), ctrl: true };
  if (ch === ' ') return { name: 'space', text: ' ' };
  return { name: ch.length === 1 ? ch.toLowerCase() : ch, text: ch, ...(ch !== ch.toLowerCase() ? { shift: true } : {}) };
}

/** Parses one CSI sequence body (after ESC [): params and final byte. */
function csiKey(params: string, final: string): Key | null {
  // SGR mouse report, ESC [ < button ; x ; y M/m: only the wheel means anything here; clicks and moves are dropped.
  if (params.startsWith('<')) {
    const button = Number(params.slice(1).split(';')[0]) & ~(4 | 8 | 16);
    return final === 'M' && button === 64 ? { name: 'wheelup' } : final === 'M' && button === 65 ? { name: 'wheeldown' } : null;
  }
  const parts = params.split(';');
  if (final === 'u') {
    const code = Number(parts[0]);
    const k = charKey(code);
    const m = mods(Number(parts[1] ?? 1));
    if (m.shift && k.text && k.text.length === 1) {
      k.text = k.text.toUpperCase();
    }
    return { ...k, ...m };
  }
  if (final === '~') {
    const n = Number(parts[0]);
    if (n === 27) {
      // xterm modifyOtherKeys: ESC [ 27 ; mod ; code ~
      return { ...charKey(Number(parts[2])), ...mods(Number(parts[1] ?? 1)) };
    }
    const name = TILDE[n];
    return name ? { name, ...mods(Number(parts[1] ?? 1)) } : null;
  }
  const name = CSI_FINAL[final];
  if (!name) return null;
  const k: Key = { name, ...mods(Number(parts[1] ?? 1)) };
  if (final === 'Z') k.shift = true;
  return k;
}

/**
 * Decodes as many keys as buf holds. `rest` is an incomplete escape sequence or paste to keep for the next chunk.
 * With final=true (the escape timeout fired), a lone ESC is the escape key; an unfinished paste is never cut.
 */
export function decode(buf: string, final = false): { keys: Key[]; rest: string } {
  const keys: Key[] = [];
  let i = 0;
  while (i < buf.length) {
    if (buf.startsWith(PASTE_START, i)) {
      const end = buf.indexOf(PASTE_END, i + PASTE_START.length);
      if (end < 0) return { keys, rest: buf.slice(i) };
      const text = buf.slice(i + PASTE_START.length, end).replace(/\r\n?/g, '\n');
      keys.push({ name: 'paste', text });
      i = end + PASTE_END.length;
      continue;
    }
    const ch = buf[i]!;
    if (ch !== '\x1b') {
      const cp = buf.codePointAt(i)!;
      const s = String.fromCodePoint(cp);
      keys.push(plainKey(s));
      i += s.length;
      continue;
    }
    // ESC: a sequence, alt+key, or the escape key.
    const next = buf[i + 1];
    if (next === undefined) {
      if (final) {
        keys.push({ name: 'escape' });
        i++;
        continue;
      }
      return { keys, rest: buf.slice(i) };
    }
    if (next === '[') {
      const m = /^\x1b\[([0-9;:?<]*)([\x20-\x2f]*)([\x40-\x7e])/.exec(buf.slice(i));
      if (!m) {
        if (final) {
          keys.push({ name: '[', alt: true, text: '[' });
          i += 2;
          continue;
        }
        return { keys, rest: buf.slice(i) };
      }
      const k = csiKey(m[1]!.replace(/:/g, ';'), m[3]!);
      if (k) keys.push(k);
      i += m[0].length;
      continue;
    }
    if (next === 'O') {
      const f = buf[i + 2];
      if (f === undefined) {
        if (final) {
          keys.push({ name: 'o', alt: true, shift: true, text: 'O' });
          i += 2;
          continue;
        }
        return { keys, rest: buf.slice(i) };
      }
      const name = CSI_FINAL[f];
      if (name) keys.push({ name });
      i += 3;
      continue;
    }
    if (next === '\x1b') {
      keys.push({ name: 'escape' });
      i++;
      continue;
    }
    const k = plainKey(next);
    keys.push({ ...k, alt: true });
    i += 2;
  }
  return { keys, rest: '' };
}

/** Feeds chunks in, emits keys; a lone ESC waits escMs for the rest of a sequence before it counts as escape. */
export class KeyReader {
  private buf = '';
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private onKey: (k: Key) => void,
    private escMs = 10,
  ) {}

  feed(chunk: string): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const { keys, rest } = decode(this.buf + chunk);
    this.buf = rest;
    for (const k of keys) this.onKey(k);
    if (this.buf && !this.buf.startsWith(PASTE_START)) {
      this.timer = setTimeout(() => this.flush(), this.escMs);
    }
  }

  /** Decodes what is left as complete input. */
  flush(): void {
    this.timer = null;
    const { keys, rest } = decode(this.buf, true);
    this.buf = rest;
    for (const k of keys) this.onKey(k);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
