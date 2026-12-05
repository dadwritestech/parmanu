import type { PlanAnswer } from '../perm/plan-tool';
import type { Mode } from '../perm/policy';
import { createInterface } from 'node:readline/promises';
import type { Ledger } from '../ledger/ledger';
import type { AskAnswer, AskTrigger } from '../signals/types';

/** A tool call waiting on the user's permission (src/perm). */
export interface ToolRequest {
  /** The tool as rules name it (Bash, Edit, …) and what it acts on: the command, the path, or the arguments. */
  tool: string;
  detail: string;
  /** The ask rule that matched, when one did. */
  rule?: string;
  /** What "don't ask again" does, shown on that answer; undefined offers no such answer. */
  always?: string;
}

/** Run it, run it and stop asking, or refuse (with what the user typed, if anything). */
export type ToolAnswer = 'yes' | 'always' | { no: string };

export interface Asker {
  ask(t: AskTrigger): Promise<AskAnswer>;
  approveDestructive(cmd: string): Promise<boolean>;
  /** Chat: may this tool call run? Undefined where nobody can answer. */
  approveTool?(r: ToolRequest): Promise<ToolAnswer>;
  /** Chat: the plan from plan mode; `back` is the mode approving it returns to. */
  approvePlan?(plan: string, back: Mode): Promise<PlanAnswer>;
}

export class HeadlessAsker implements Asker {
  async ask(t: AskTrigger): Promise<AskAnswer> {
    return {
      text: `No human available. Proceed with: ${t.default}. Make the most reasonable assumption, record it with the note tool, and continue.`,
      choice: t.default,
      auto: true,
    };
  }

  async approveDestructive(_cmd: string): Promise<boolean> {
    return false;
  }
}

export type Prompt = (question: string) => Promise<string>;

export function readlinePrompt(): Prompt {
  return async (q) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return await rl.question(q);
    } finally {
      rl.close();
    }
  };
}

export class TtyAsker implements Asker {
  constructor(private prompt: Prompt = readlinePrompt()) {}

  async ask(t: AskTrigger): Promise<AskAnswer> {
    const opts = t.options.length ? t.options : [t.default];
    const text = [
      `\n? parmanu needs you (${t.kind}): ${t.summary}`,
      ...t.tried.map((x) => `  tried: ${x}`),
      ...opts.map((o, i) => `  ${i + 1}) ${o}${o === t.default ? '  (default)' : ''}`),
      'Pick a number, press Enter for the default, or type an answer: ',
    ].join('\n');
    const raw = (await this.prompt(text)).trim();
    if (!raw) return { text: t.default, choice: t.default, auto: false };
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 1 && n <= opts.length) return { text: opts[n - 1], choice: opts[n - 1], auto: false };
    return { text: raw, auto: false };
  }

  async approveDestructive(cmd: string): Promise<boolean> {
    const a = (await this.prompt(`\n! The model wants to run a destructive command:\n  ${cmd}\nAllow it? [y/N] `)).trim().toLowerCase();
    return a === 'y' || a === 'yes';
  }
}

export function withLedger(asker: Asker, ledger: Ledger): Asker {
  return {
    async ask(t) {
      ledger.append('ask', { ...t });
      const a = await asker.ask(t);
      ledger.append('answer', { kind: t.kind, ...a });
      return a;
    },
    async approveDestructive(cmd) {
      const ok = await asker.approveDestructive(cmd);
      ledger.append('destructive', { cmd, approved: ok });
      return ok;
    },
  };
}
