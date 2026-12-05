import type { Terminal } from './terminal';
import { RESET, truncate, width } from './width';

/**
 * Draws full frames (one string per screen row) and writes only the rows that changed since the last frame.
 * Each frame is one write wrapped in synchronized-output marks, so the terminal never shows half a frame.
 */
export class Renderer {
  private prev: string[] = [];
  private cols = 0;
  private rowsN = 0;

  constructor(private term: Terminal) {}

  draw(lines: string[]): void {
    const { columns, rows } = this.term;
    const full = columns !== this.cols || rows !== this.rowsN;
    let out = '\x1b[?2026h';
    if (full) {
      out += '\x1b[2J';
      this.prev = [];
      this.cols = columns;
      this.rowsN = rows;
    }
    const next: string[] = [];
    for (let r = 0; r < rows; r++) {
      const line = truncate(lines[r] ?? '', columns, '');
      next.push(line);
      if (this.prev[r] === line) continue;
      out += `\x1b[${r + 1};1H${line}${RESET}`;
      if (width(line) < columns) out += '\x1b[K';
    }
    out += '\x1b[?2026l';
    this.prev = next;
    this.term.write(out);
  }

  /** Forgets the last frame, so the next draw repaints every row. */
  invalidate(): void {
    this.prev = [];
    this.cols = 0;
  }
}

/**
 * Inline mode: no alternate screen. Lines that leave the live area are written once and become the terminal's
 * own scrollback; only the live area at the bottom (recent transcript, the box, the footer) is redrawn.
 */
export class InlineRenderer {
  /** Rows the live area took in the last frame; the next frame starts by going back up over them. */
  private liveRows = 0;
  private cols = 0;

  constructor(private term: Terminal) {}

  /** frozen: written above the live area, never again. live: replaces the last live area; keep it under the screen height. */
  draw(frozen: string[], live: string[]): void {
    const { columns } = this.term;
    let out = '\x1b[?2026h\r';
    // A width change reflows what is on screen, so the old live area cannot be found again: start on a clear screen.
    if (this.cols && columns !== this.cols) out += '\x1b[2J\x1b[H';
    else if (this.liveRows > 1) out += `\x1b[${this.liveRows - 1}A`;
    out += '\x1b[J';
    for (const l of frozen) out += `${truncate(l, columns, '')}${RESET}\r\n`;
    out += live.map((l) => `${truncate(l, columns, '')}${RESET}`).join('\r\n');
    out += '\x1b[?2026l';
    this.cols = columns;
    this.liveRows = live.length;
    this.term.write(out);
  }
}
