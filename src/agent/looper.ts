/**
 * Looped episodes: the loop-transformer pattern in the agent loop.
 *
 * Looped transformers (TRM, Inkling 2 Mini, Ouro) get depth from one block run several times, where every pass re-reads
 * the original input and carries only a small state: the answer y and a latent z, kept apart (TRM: merging them cut
 * Sudoku from 87.4% to 71.9%). parmanu ran one long conversation instead: 9B java/pov worked at up to 47k tokens of its
 * own failed attempts. Here a pass is a short conversation that starts from the task packet (x, identical every pass),
 * the code as it is (y) and the model's own loop note (z), and ends after failed checks; the note is rewritten at each
 * boundary from the previous one.
 */

export interface LoopOpts {
  /** Failed checks within a pass before it ends (one immediate retry on fresh evidence, then a reset). */
  checks: number;
  /** Session growth within a pass, in tokens, that ends it at the next failed check. */
  tokens: number;
}

export const LOOP = { checks: 3, worsePasses: 2, tokens: 14_000, codeTokens: 6_000, noteTokens: 700, noteChars: 2_400 } as const;

/** ANU_LOOP=0 turns looping off; ANU_LOOP_CHECKS and ANU_LOOP_TOKENS override the pass limits. */
export function loopFromEnv(env: Record<string, string | undefined>): LoopOpts | null {
  if (env.ANU_LOOP === '0') return null;
  const n = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);
  return { checks: n(env.ANU_LOOP_CHECKS, LOOP.checks), tokens: n(env.ANU_LOOP_TOKENS, LOOP.tokens) };
}

export class Looper {
  pass = 1;
  /** The loop note z: Evidence / Cause / Ruled out / Next, rewritten by the model at each boundary. */
  note = '';
  private startTokens = 0;
  private failed = 0;
  /** Diff hashes the work tree had at earlier pass ends: ending on one again is a fixed point that is not the answer. */
  private seen = new Set<string>();
  /** Pass ends in a row on code further from passing than the best version. */
  private worse = 0;

  constructor(readonly opts: LoopOpts) {}

  /** A check run attached to an edit. */
  onCheck(failed: boolean): void {
    if (failed) this.failed++;
  }

  /**
   * Whether the pass ends after this turn: only after a turn whose check failed, never mid-way through a failed edit or
   * once the check has passed, and only when the pass has used its failed checks or grown too long.
   */
  due(s: { tokens: number; checkFailedThisTurn: boolean; lastEditFailed: boolean; green: boolean }): boolean {
    if (!s.checkFailedThisTurn || s.lastEditFailed || s.green) return false;
    return this.failed >= this.opts.checks || s.tokens - this.startTokens >= this.opts.tokens;
  }

  /** True when the work tree ends a pass exactly as it ended an earlier one. */
  fixedPoint(diffHash: string): boolean {
    const again = this.seen.has(diffHash);
    this.seen.add(diffHash);
    return again;
  }

  /**
   * Whether to put the best version back at this pass end. Only after LOOP.worsePasses pass ends in a row were worse:
   * a fix in progress often scores worse for a while (9B loop r1: restoring at every worse end cost go/bowling,
   * go/forth and go/dominoes their progress).
   */
  restoreDue(worse: boolean): boolean {
    this.worse = worse ? this.worse + 1 : 0;
    if (this.worse < LOOP.worsePasses) return false;
    this.worse = 0;
    return true;
  }

  /** Starts the next pass on a session of `tokens` tokens. */
  begin(tokens: number): void {
    this.pass++;
    this.failed = 0;
    this.startTokens = tokens;
  }
}

/** Keeps a note within its budget, from the top: the headings come first and matter most. */
export function clipNote(note: string): string {
  const t = note.trim();
  return t.length > LOOP.noteChars ? `${t.slice(0, LOOP.noteChars)}\n[...]` : t;
}

export const LOOP_REQUEST = (prev: string) =>
  `This pass is over. The conversation will be replaced by a fresh one that starts from the task, the code as it is now, and a loop note that you write now. Do not call any tools. Write the note with exactly these headings, at most 300 words, concrete: exact file paths, function names, test names, error lines.

## Evidence
(The failing line from the latest check, quoted exactly.)
## Cause
(What in the code makes it fail, as far as you can tell.)
## Ruled out
(Approaches already tried that did not work, one line each, and why. Keep every item from the previous note unless it turned out wrong.)
## Next
(The one change to make next.)
${prev ? `\nThe previous loop note:\n${prev}` : ''}`;

export interface PassView {
  pass: number;
  minutesLeft: number;
  note: string;
  /** The changed files, in full or as a diff (see codeView). */
  code: string;
  check: string | null;
  checkTail: string;
  facts: string;
  escalate: boolean;
  restored: boolean;
}

export function passMessage(v: PassView): string {
  return [
    `# Pass ${v.pass}\nAbout ${v.minutesLeft} min left. This is a fresh start on the same task: the earlier passes are summed up in your loop note below, and the code below is the code as it is now.`,
    v.restored
      ? 'The harness put back the closest version so far, because the last pass ended further from passing; your note says what that pass tried.'
      : '',
    `## Your loop note\n${v.note || '(none yet)'}`,
    `## The code now\n${v.code}`,
    v.check ? `## Latest check: \`${v.check}\`\n${v.checkTail}` : '',
    v.facts,
    v.escalate
      ? '**Your last passes ended on code you had already tried. Take a different approach from everything under Ruled out.**'
      : '',
    'Start by quoting the failing line you will fix, then edit.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * The changed files for the pass message: each in full when they fit the budget together, else the diff against base
 * (cut to the budget), so the model need not re-read them.
 */
export function codeView(files: { path: string; content: string | null }[], diff: string, budgetTokens: number = LOOP.codeTokens): string {
  if (!files.length) return '(No files changed yet.)';
  const chars = budgetTokens * 3.2;
  const full = files.map((f) => (f.content === null ? `### ${f.path}\n(deleted)` : `### ${f.path}\n\`\`\`\n${f.content}\n\`\`\``)).join('\n\n');
  if (full.length <= chars) return full;
  const d = diff.length > chars ? `${diff.slice(0, chars)}\n[... diff cut ...]` : diff;
  return `Changed: ${files.map((f) => f.path).join(', ')}. Too large to show in full; the diff against the start:\n\`\`\`diff\n${d}\n\`\`\``;
}
