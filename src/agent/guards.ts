/**
 * Stall guards. M2's first slice showed the other half of the 27B's M0 problem: besides not noticing it is done, it
 * can stay in the Understand step for 30 turns, rerunning near-identical probe scripts and never registering a check
 * or touching the source. Each guard fires once and says what the next concrete action is.
 */
export interface Progress {
  turn: number;
  /** Turn the first check was registered, or null. */
  checkTurn: number | null;
  /** Last turn a file that existed at the start was edited, or null. */
  fixTurn: number | null;
  green: boolean;
  sent: string[];
}

export const NUDGE = {
  noCheck: (n: number) =>
    `You have spent ${n} turns investigating without a check. Stop exploring: write the smallest script that shows the problem the task describes (it should fail now), and register it with set_check in your next reply.`,
  noCheckHard: (n: number) =>
    `${n} turns and still no check. In this reply, register a check with set_check that asserts the behaviour the task asks for. If you can't reproduce the problem exactly, assert the expected result anyway and then make the fix you believe is right.`,
  noFix: (n: number) =>
    `Your check has failed for ${n} turns and you have not changed the source yet. In one sentence, state the root cause and the line to change, then make that edit in this reply. The check will tell you if you are wrong.`,
  noGreen: (n: number) =>
    `${n} turns since you registered the check and it still fails. Step back: re-read the task, name two other places the cause could be, check the more likely one, and change course if needed. If the check itself is wrong, register a corrected one.`,
};

/** The one guard message due this turn, if any. Records it in `p.sent` so each fires once. */
export function stallNote(p: Progress): string | null {
  const due = (key: string, cond: boolean, msg: string) => {
    if (!cond || p.sent.includes(key)) return null;
    p.sent.push(key);
    return msg;
  };
  if (p.checkTurn === null) {
    // Past turn 14 the hard nudge repeats every 10 turns: a single reminder was not enough (django-11149, M2: 50 turns).
    const again = p.turn > 14 && (p.turn - 14) % 10 === 0;
    return (
      due(`noCheckHard@${p.turn}`, again, NUDGE.noCheckHard(p.turn)) ??
      due('noCheckHard', p.turn >= 14, NUDGE.noCheckHard(p.turn)) ??
      due('noCheck', p.turn >= 8, NUDGE.noCheck(p.turn))
    );
  }
  if (p.green) return null;
  const sinceCheck = p.turn - p.checkTurn;
  const editedSince = p.fixTurn !== null && p.fixTurn >= p.checkTurn;
  return due('noFix', !editedSince && sinceCheck >= 8, NUDGE.noFix(sinceCheck)) ?? due('noGreen', sinceCheck >= 20, NUDGE.noGreen(sinceCheck));
}

/** A shell command reduced to what makes it the same probe: whitespace collapsed, first 100 characters. */
export const probeKey = (cmd: string) => cmd.replace(/\s+/g, ' ').trim().slice(0, 100);

/**
 * Counts reruns of the same probe while the code is unchanged. Rerunning a test after an edit is normal; rerunning a
 * variation of the same script against the same code is the loop seen in M2.
 */
export class Repeats {
  private seen = new Map<string, number>();
  private last = new Map<string, string>();
  private key = (cmd: string, diff: string) => `${probeKey(cmd)}\u0000${Bun.hash(diff)}`;
  note(cmd: string, diff: string, out?: string): string | null {
    const key = this.key(cmd, diff);
    const n = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, n);
    if (out !== undefined) this.last.set(key, out);
    if (n < 3) return null;
    return `

(Note from the harness: you have now run a command starting like this ${n} times, and the code has not changed in between. Another variation of the same probe will not tell you more. Decide what the cause is and act on it: register a check, or edit the code.)`;
  }
  /**
   * After four runs of the same command against the same code, the fifth is not run: the note alone did not stop a
   * 9B model writing the same file 29 times (rust/macros). The refusal carries the last output, so nothing is lost.
   */
  refuse(cmd: string, diff: string): string | null {
    const key = this.key(cmd, diff);
    const n = this.seen.get(key) ?? 0;
    if (n < 4) return null;
    this.seen.set(key, n + 1);
    const last = (this.last.get(key) ?? '').slice(-1500);
    return `(The harness did not run this command: you have run it ${n} times already and the code has not changed since. Its last output was:
${last}
Running it again will give the same result. Edit the code, or do something different.)`;
  }
}

/**
 * Spots a reply that repeats, call for call, an earlier reply on the same code and changed nothing. At temperature
 * 0.2 a stuck 27B model sends the same 116-token edit 140 times (h2h Q6 javascript/pig-latin, python/food-chain):
 * each copy in the history makes the next one likelier, and the error it gets back does not change its context
 * enough to change its reply. Bash is left to Repeats, which allows a few reruns.
 */
export class Loops {
  private seen = new Set<string>();
  /** Repeats in a row; any reply that is new or changes the code resets it. */
  streak = 0;
  /** Where the conversation is cut back to on a repeat: just before the loop note, so only the newest note stays. */
  mark: number | null = null;

  /** Records a reply's calls; true when it repeats one already seen on the same code and the code did not change. */
  repeat(calls: Array<{ name: string; args: unknown }>, diffBefore: string, diffAfter: string): boolean {
    const key = `${JSON.stringify(calls.map((c) => [c.name, c.args]))}\u0000${Bun.hash(diffBefore)}`;
    const seen = this.seen.has(key);
    this.seen.add(key);
    const rep = seen && diffAfter === diffBefore;
    this.streak = rep ? this.streak + 1 : 0;
    if (!rep) this.mark = null;
    return rep;
  }

  /**
   * The temperature for the next reply: above the usual one (`base`; unset means the server default, taken as 1.0)
   * and hotter with each repeat in a row, so the same bytes cannot come out again. Undefined when not looping.
   */
  temperature(base?: number): number | undefined {
    if (this.streak <= 0) return undefined;
    const b = base ?? 1;
    const t = Math.min(Math.max(b + 0.1 * this.streak, 0.6 + 0.2 * this.streak), Math.max(b, 1) + 0.2);
    return Math.round(t * 10) / 10;
  }
}
