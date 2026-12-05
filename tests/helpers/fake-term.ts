import type { Terminal } from '../../src/tui/terminal';
import { graphemeWidth } from '../../src/tui/width';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * A terminal for tests. It keeps a plain-text screen by applying what is written: cursor moves (CSI r;c H, CSI n A),
 * erase to end of line (CSI K), erase below (CSI J), clear (CSI 2J); every other escape (styles, modes) is ignored.
 * A newline on the last row scrolls the top row into scrollback, as a real terminal does.
 */
export class FakeTerminal implements Terminal {
  columns: number;
  rows: number;
  written = '';
  /** Rows scrolled off the top, oldest first, trailing spaces removed. */
  scrollback: string[] = [];
  started = false;
  private grid: string[][] = [];
  private r = 0;
  private c = 0;
  private onData: ((s: string) => void) | null = null;
  private onResize: (() => void) | null = null;

  constructor(columns = 80, rows = 24) {
    this.columns = columns;
    this.rows = rows;
    this.clear();
  }

  private clear(): void {
    this.grid = Array.from({ length: this.rows }, () => Array<string>(this.columns).fill(' '));
  }

  write(s: string): void {
    this.written += s;
    let i = 0;
    while (i < s.length) {
      if (s[i] === '\x1b') {
        const m = /^\x1b\[([0-9;?]*)([ -/]*)([@-~])/.exec(s.slice(i));
        if (m) {
          this.csi(m[1]!, m[3]!);
          i += m[0].length;
          continue;
        }
        const osc = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(s.slice(i));
        i += osc ? osc[0].length : 1;
        continue;
      }
      let j = i;
      while (j < s.length && s[j] !== '\x1b') j++;
      for (const { segment } of segmenter.segment(s.slice(i, j))) this.put(segment);
      i = j;
    }
  }

  private csi(params: string, final: string): void {
    if (final === 'H') {
      const [row, col] = params.split(';').map((n) => Number(n || 1));
      this.r = (row ?? 1) - 1;
      this.c = (col ?? 1) - 1;
    } else if (final === 'K') {
      const line = this.grid[this.r];
      if (line) for (let x = this.c; x < this.columns; x++) line[x] = ' ';
    } else if (final === 'J' && params === '2') {
      this.clear();
    } else if (final === 'J' && !params) {
      for (let y = this.r; y < this.rows; y++) {
        const line = this.grid[y];
        if (line) for (let x = y === this.r ? this.c : 0; x < this.columns; x++) line[x] = ' ';
      }
    } else if (final === 'A') {
      this.r = Math.max(0, this.r - Number(params || 1));
    }
  }

  private put(g: string): void {
    // The segmenter keeps "\r\n" as one grapheme.
    if (g === '\n' || g === '\r\n') {
      this.c = 0;
      if (this.r < this.rows - 1) this.r++;
      else {
        this.scrollback.push(this.grid.shift()!.join('').replace(/\s+$/, ''));
        this.grid.push(Array<string>(this.columns).fill(' '));
      }
      return;
    }
    if (g === '\r') {
      this.c = 0;
      return;
    }
    const w = graphemeWidth(g);
    const line = this.grid[this.r];
    if (!line || w === 0) return;
    if (this.c < this.columns) line[this.c] = g;
    if (w === 2 && this.c + 1 < this.columns) line[this.c + 1] = '';
    this.c += w;
  }

  /** The screen as text, one string per row, trailing spaces removed. */
  screen(): string[] {
    return this.grid.map((l) => l.join('').replace(/\s+$/, ''));
  }

  /** The screen joined with newlines, for toContain checks. */
  text(): string {
    return this.screen().join('\n');
  }

  start(onData: (s: string) => void, onResize: () => void): void {
    this.started = true;
    this.onData = onData;
    this.onResize = onResize;
  }

  stop(): void {
    this.started = false;
  }

  /** Types input, as the user would. */
  send(s: string): void {
    this.onData?.(s);
  }

  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.clear();
    this.onResize?.();
  }
}
