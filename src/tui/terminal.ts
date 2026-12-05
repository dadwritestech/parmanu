/** The terminal the TUI draws on: the real one (alternate screen, raw mode) or a fake one in tests. */

export interface Terminal {
  readonly columns: number;
  readonly rows: number;
  write(s: string): void;
  /** Starts input: onData gets raw input text, onResize fires when the size changes. */
  start(onData: (s: string) => void, onResize: () => void): void;
  /** Restores the terminal. Safe to call twice. */
  stop(): void;
}

/** Alternate screen, hidden cursor, bracketed paste and SGR mouse reports (for the wheel) on; clear. */
export const ENTER = '\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[H';
/** Mouse reports and bracketed paste off, cursor shown, main screen back. */
export const LEAVE = '\x1b[?1006l\x1b[?1000l\x1b[?2004l\x1b[?25h\x1b[?1049l';
/** Inline mode (ANU_TUI=inline) stays on the main screen, so the transcript ends up in the terminal's scrollback. */
export const ENTER_INLINE = '\x1b[?25l\x1b[?2004h';
export const LEAVE_INLINE = '\x1b[?2004l\x1b[?25h';

export class ProcessTerminal implements Terminal {
  private started = false;
  private poll: ReturnType<typeof setInterval> | null = null;
  private onData: ((b: Buffer | string) => void) | null = null;
  private onResize: (() => void) | null = null;
  private readonly restore = () => this.stop();

  constructor(private readonly inline = false) {}

  get columns(): number {
    return process.stdout.columns || 80;
  }

  get rows(): number {
    return process.stdout.rows || 24;
  }

  write(s: string): void {
    process.stdout.write(s);
  }

  start(onData: (s: string) => void, onResize: () => void): void {
    if (this.started) return;
    this.started = true;
    this.write(this.inline ? ENTER_INLINE : ENTER);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    this.onData = (b) => onData(typeof b === 'string' ? b : b.toString('utf8'));
    process.stdin.on('data', this.onData);
    process.stdin.resume();
    this.onResize = onResize;
    process.stdout.on('resize', onResize);
    // Some Windows consoles never send 'resize'; poll the size as well.
    let size = `${this.columns}x${this.rows}`;
    this.poll = setInterval(() => {
      const now = `${this.columns}x${this.rows}`;
      if (now !== size) {
        size = now;
        onResize();
      }
    }, 300);
    process.on('exit', this.restore);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    if (this.onData) process.stdin.off('data', this.onData);
    if (this.onResize) process.stdout.off('resize', this.onResize);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
    process.off('exit', this.restore);
    this.write(this.inline ? LEAVE_INLINE : LEAVE);
  }
}
