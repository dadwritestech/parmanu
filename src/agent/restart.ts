/**
 * RestartSmart (arXiv 2608.03222, Fail-Fast Restart-Smart): when a run has really stalled, the conversation starts over
 * from the task and the closest version of the code, and the stalled attempt is kept on the side as an optional
 * overlay the model may read, take or ignore. Unlike the looper, it fires rarely (a real stall, at most `max` times)
 * and carries the old attempt as code, not as a prose note.
 */

export const RESTART = {
  /** Failed checks in a row that did not beat the best score so far. */
  stallChecks: 8,
  /** A restart only pays off once the conversation is long. */
  minTokens: 16_000,
  /** Restarts per run. */
  max: 2,
  /** Inline diff of the stalled attempt, beyond which only the saved files are named. */
  patchChars: 5000,
  /** No restart in the last minutes: a new conversation needs time to re-read. */
  minMinutes: 2,
};

export interface RestartOpts {
  stallChecks: number;
  minTokens: number;
  max: number;
}

export function restartFromEnv(env: Record<string, string | undefined>): RestartOpts | null {
  if (env.ANU_RESTART !== '1') return null;
  const num = (v: string | undefined, d: number) => {
    const n = Number(v);
    return v !== undefined && Number.isFinite(n) && n > 0 ? n : d;
  };
  return {
    stallChecks: num(env.ANU_RESTART_CHECKS, RESTART.stallChecks),
    minTokens: num(env.ANU_RESTART_TOKENS, RESTART.minTokens),
    max: num(env.ANU_RESTART_MAX, RESTART.max),
  };
}

export interface RestartTurn {
  tokens: number;
  minutesLeft: number;
  green: boolean;
  lastEditFailed: boolean;
  /** The thrash guard sees rewrites that stopped getting closer this turn. */
  thrash: boolean;
}

export class Restarter {
  count = 0;
  /** Failed checks since the best score last improved. */
  stale = 0;
  private best = Number.NEGATIVE_INFINITY;
  constructor(readonly opts: RestartOpts) {}

  onCheck(failed: boolean, score: number): void {
    if (!failed) {
      this.stale = 0;
      return;
    }
    if (score > this.best) {
      this.best = score;
      this.stale = 0;
    } else this.stale++;
  }

  due(t: RestartTurn): boolean {
    if (t.green || t.lastEditFailed || this.count >= this.opts.max) return false;
    if (t.minutesLeft < RESTART.minMinutes || t.tokens < this.opts.minTokens) return false;
    return t.thrash || this.stale >= this.opts.stallChecks;
  }

  begin(): void {
    this.count++;
    this.stale = 0;
  }
}

export interface RestartView {
  n: number;
  minutesLeft: number;
  /** The code as it is after the restore (codeView). */
  code: string;
  check: string | null;
  checkTail: string;
  /** Diff from the restored code to the stalled attempt; empty when they are the same. */
  attempt: string;
  /** Where the stalled files were saved, relative to the repository root. */
  attemptDir: string;
  restored: boolean;
  facts: string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[... the rest is in the saved files]` : s);

export function restartMessage(v: RestartView): string {
  const parts = [
    `# Fresh start ${v.n}`,
    `The previous conversation stalled: many checks in a row did not get closer to passing. It has been cleared. About ${v.minutesLeft} min left.`,
    v.restored
      ? 'The code has been put back to the version that came closest to passing so far. This is it:'
      : 'This is the code as it is now:',
    v.code,
  ];
  if (v.check) parts.push(`The check \`${v.check}\` on this code:\n${v.checkTail || '(no output)'}`);
  if (v.attempt.trim()) {
    parts.push(
      `## The stalled attempt (optional)\nThe files as the stalled conversation left them are saved under \`${v.attemptDir}/\`. Its changes on top of the code above:\n\`\`\`diff\n${clip(v.attempt, RESTART.patchChars)}\n\`\`\`\nIt did not pass. Use any part of it that helps, or ignore it.`,
    );
  }
  if (v.facts) parts.push(v.facts);
  parts.push('Read the failing line in the check output first, decide the cause, then edit.');
  return parts.join('\n\n');
}
