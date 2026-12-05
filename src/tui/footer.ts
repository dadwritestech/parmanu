import { cite, muted } from './style';
import { truncate, width as widthOf } from './width';

export interface FooterState {
  cwd: string;
  model: string;
  runId?: string;
  /** Tokens in the session's context now, and the window size. */
  ctxUsed?: number;
  window?: number;
  /** Prompt and completion tokens summed over the session. */
  tokensIn: number;
  tokensOut: number;
  busy: boolean;
  /** When the running turn started (ms since epoch). */
  startedAt?: number;
  /** What the turn is doing: thinking, a tool name, … */
  phase?: string;
  /** Tokens the model has written in the running turn: counted for finished steps, estimated while one streams. */
  turnTokens?: number;
  /** The thinking level, shown as "think <level>". */
  level?: string;
  /** The session's cost so far, already formatted ("$0.00"). */
  cost?: string;
  /** The permission mode's label ("⏸ plan mode"); empty or undefined in auto. */
  mode?: string;
  /** The status line command's output (ANU_STATUS_LINE): shown instead of the built-in right side. */
  custom?: string;
}

const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/** 950 → "950", 12_345 → "12.3k", 2_500_000 → "2.5M". */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

/** 65_000 → "1m05s", 9_000 → "9s". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/**
 * One status line: a spinner, elapsed time and phase while busy; then cwd, run, context, tokens and model, two spaces apart.
 * Never wider than width: the cwd is shortened first.
 */
export function renderFooter(s: FooterState, width: number, now = Date.now()): string {
  const live = s.turnTokens ? ` (${compact(s.turnTokens)} tokens)` : '';
  const left = s.busy ? `${cite(SPIN[Math.floor(now / 80) % SPIN.length]!)} ${elapsed(now - (s.startedAt ?? now))} ${s.phase ?? 'working'}${live}  ` : '';
  const parts = [
    s.mode,
    s.runId,
    s.ctxUsed !== undefined && s.window ? `ctx ${compact(s.ctxUsed)}/${compact(s.window)}` : undefined,
    `↑${compact(s.tokensIn)} ↓${compact(s.tokensOut)}`,
    s.model,
    s.level ? `think ${s.level}` : undefined,
    s.cost,
  ].filter(Boolean);
  const right = s.custom ?? parts.join('  ');
  const room = width - widthOf(left) - widthOf(right) - 3;
  const cwd = room >= 8 ? `${truncate(s.cwd, room)}  ` : '';
  return truncate(left + (s.custom !== undefined ? muted(cwd) + right : muted(cwd + right)), width);
}
