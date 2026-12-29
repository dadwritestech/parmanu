import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { changedFiles, fileAtRef, git, revertFiles } from '../git/git';
import type { Message, ToolSchema } from '../llm/types';
import { CASES_FORM, casesForReview, untested, untestedMessage } from './cases';

/**
 * The fresh reviewer: where a run would end done, a second conversation with no history checks the work against every
 * line of the request, and its findings go back to the builder. On six large pull requests the 27B, the 35B and Haiku
 * lost most of their points on work the builder believed was finished: its own tests failing, a note in the request
 * skipped, docs not written, files left behind. The builder's conversation is left alone, so nothing it knew is lost.
 */
export const REVIEW = {
  /** Reviews per run: the second one checks the fixes, and only when something changed. */
  max: 2,
  turns: 30,
  thinkBudget: 6_000,
  maxTokens: 12_000,
  /** The review is cut off at this share of the time left, and at capMs. */
  share: 0.35,
  capMs: 12 * 60_000,
  /**
   * A run still going at this share of its time gets its first review then. Three of six 27B runs used their whole hour
   * and so never had one; at 70% there are about 6 minutes for the review and 12 to act on it.
   */
  clock: 0.7,
  /** Writing the answer: little thinking and its own time. One review thought for two minutes, then ran out while answering. */
  answerThink: 1_000,
  answerMs: 120_000,
  /** With less time than this left, the run ends without a review: the builder could not act on it. */
  minLeftMs: 6 * 60_000,
  /** Share of the context window after which the reviewer must answer. */
  window: 0.6,
  taskChars: 24_000,
  fileChars: 8_000,
  testChars: 1_200,
  verdictChars: 8_000,
};

/** ANU_REVIEW=1 turns the reviewer on. */
export const reviewFromEnv = (env: Record<string, string | undefined>): boolean => env.ANU_REVIEW === '1';

export const REVIEW_SYSTEM = `You are a senior engineer reviewing a change someone else made to a repository, before it is handed in. You did not write it, and the author may be wrong about it being finished.
You can read files, search, and run commands. You do not fix anything: every file you create or change is put back when the review ends. To try something, run a short script from the shell.
Do not trust the author's tests to prove the change right. Run them, and also try the behaviour the request describes yourself, above all the cases the author's tests leave out.
Your memory of how a language, a library or another version behaves may be out of date or wrong. Before you use such a fact, in a problem or in the fix you propose, run a short command that shows it here. If it cannot be shown here, write it under ASSUMES.`;

/** The reviewer's notebook: what it has shown so far, so a review that is cut off still hands something back. */
export const NOTE_PROBLEM: ToolSchema = {
  name: 'note_problem',
  description: 'Write down one problem as soon as you have shown it is real. If the review is cut off, these notes are what the author gets.',
  parameters: {
    type: 'object',
    properties: {
      where: { type: 'string', description: 'file:line' },
      wrong: { type: 'string', description: 'What happens, and what the request says should happen' },
      seen: { type: 'string', description: 'The command you ran and what it printed, or the code that shows it' },
      fix: { type: 'string', description: 'The change to make' },
      assumes: { type: 'string', description: 'Anything above, the fix included, about how a language, a library or another version behaves that you did not see in output here; NONE if there is nothing' },
    },
    required: ['where', 'wrong', 'seen'],
  },
};

const line = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** One note in the form of a finding, or null when it does not say what is wrong. */
export function noteText(args: Record<string, unknown>): string | null {
  if (!line(args.wrong)) return null;
  const rows = [['WRONG', line(args.wrong)], ['SEEN', line(args.seen)], ['FIX', line(args.fix)], ['ASSUMES', line(args.assumes)]].filter(([k, v]) => v && !(k === 'ASSUMES' && /^none\b/i.test(v!)));
  return cut([`WHERE: ${line(args.where) || '(not said)'}`, ...rows.map(([k, v]) => `   ${k}: ${v}`)].join('\n'), 1_500);
}

/** The notes as a numbered list, as parseReview would give it; '' when there are none. */
export const notesVerdict = (notes: string[]): string => cut(notes.slice(0, 8).map((n, i) => `${i + 1}. ${n}`).join('\n'), REVIEW.verdictChars);

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…(cut; read the file for the rest)` : s);

/** The whole change: a diff for files that existed, and new files in full, within `max` characters. */
export function changeView(root: string, base: string, max: number): string {
  const parts: string[] = [];
  let left = max;
  for (const f of changedFiles(root, base)) {
    const isNew = fileAtRef(root, base, f) === null;
    let text: string;
    if (isNew) {
      const abs = join(root, f);
      const buf = existsSync(abs) ? readFileSync(abs) : Buffer.alloc(0);
      text = buf.includes(0) ? '(binary file)' : buf.toString('utf8').replace(/\r\n/g, '\n');
      text = `NEW FILE ${f}\n${cut(text, REVIEW.fileChars)}`;
    } else {
      text = `CHANGED ${f}\n${cut(git(root, ['diff', base, '--', f]).out.replace(/\r\n/g, '\n'), REVIEW.fileChars * 2)}`;
    }
    if (text.length > left) text = `${isNew ? 'NEW FILE' : 'CHANGED'} ${f} (not shown for length; read it)`;
    left -= text.length;
    parts.push(text);
  }
  return parts.join('\n\n');
}

const TEST_CMD = /\b(pytest|unittest|tox|nox|jest|vitest|mocha|tap|node --test|bun test|npm (run )?test|pnpm (run )?test|yarn test|go test|cargo test|make (test|check)|tsc|mypy|pyright|ruff|eslint|lint)\b/;

/** The author's last test runs, oldest first, each with the end of its output. */
export function testRuns(messages: Message[], keep = 4): string {
  const outs = new Map(messages.filter((m) => m.role === 'tool').map((m) => [m.toolCallId, m.content]));
  const runs = messages
    .flatMap((m) => m.toolCalls ?? [])
    .filter((c) => c.name === 'bash' && typeof c.args.cmd === 'string' && TEST_CMD.test(c.args.cmd) && outs.has(c.id))
    .slice(-keep);
  return runs.map((c) => `$ ${String(c.args.cmd).slice(0, 400)}\n${outs.get(c.id)!.slice(-REVIEW.testChars)}`).join('\n\n');
}

export interface ReviewAsk {
  task: string;
  change: string;
  tests: string;
  /** Findings already sent in this run. */
  before: string[];
  /** The author is still working: the review was started by the clock. */
  midway?: boolean;
  /** Results of the project's own checks, which parmanu ran. */
  checks?: string[];
  /** Language versions installed here. */
  versions?: string[];
  /** The cases listed from the request before the work began. */
  cases?: string[];
}

const format = (cases: boolean) => `REQUIREMENTS
- <the requirement, short>: MET or NOT MET, <what shows it: a command and its result, or file:line>
${cases ? CASES_FORM : ''}PROBLEMS
1. WHERE: <file:line>
   WRONG: <what happens, and what the request says should happen>
   SEEN: <the command you ran and what it printed, or the code that shows it>
   FIX: <the change to make>
   ASSUMES: <anything in this problem or its fix about how a language, a library or another version behaves that you did not see in output here; NONE if there is nothing>

If you found no problem, write NO PROBLEMS under PROBLEMS.`;

export function reviewRequest(v: ReviewAsk): string {
  const parts = [`# The request\n${cut(v.task, REVIEW.taskChars)}`, `# The change\n${v.change}`];
  if (v.cases?.length) parts.push(casesForReview(v.cases));
  if (v.tests) parts.push(`# The author's last test runs (the code may have changed since)\n${v.tests}`);
  if (v.checks?.length) parts.push(`# The project's own checks, just run on this code\nDo not run these again as a whole.\n${v.checks.map((c) => `- ${c}`).join('\n')}`);
  if (v.versions?.length) parts.push(`# Installed here\n${v.versions.join('\n')}\nNothing about any other version can be shown here.`);
  if (v.before.length) {
    parts.push(`# Your earlier findings\nThe author has worked on these. Check first whether each one is really fixed, and that the fixes broke nothing.\n${v.before.join('\n\n')}`);
  }
  if (v.midway) {
    parts.push('# Where the author is\nStill working, with little time left, so parts may be missing. Put what is missing or wrong in the order it matters for the request: wrong behaviour first, then missing tests, docs and changelog, then leftovers.');
  }
  parts.push(`# What to do
1. Split the request into its separate requirements, down to single sentences and notes. Include tests, docs, types and changelog where the request or the project's habits ask for them.
2. For each one, find the code that does it and check that it does. Run it where you can, with a time limit on anything that could hang.
3. Run the author's new tests and the existing tests near the change.
4. Look for what should not be there: trial scripts, debug output, unrelated edits, broken formatting.
Call note_problem for each problem as soon as you have shown it; your time is short and may run out.
Report only what is really wrong and what you can show. Leave out style, naming and nice-to-haves. A test that also fails without this change is not a problem.
When done, answer without calling a tool, in exactly this form, with every problem that still stands, your notes included, at most 8, worst first:

${format(Boolean(v.cases?.length))}`);
  return parts.join('\n\n');
}

export const ANSWER_NOW = (why: string, cases = false) => `${why} Give your review now from what you have seen, without calling a tool, in this form:\n\n${format(cases)}`;

export type Verdict = { kind: 'clean' } | { kind: 'problems'; text: string } | { kind: 'unusable' };

/** Reads the reviewer's answer. A case marked NO TEST is sent back whatever else the answer says. */
export function parseReview(raw: string, cases: string[] = []): Verdict {
  const text = raw.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/\r\n/g, '\n');
  const v = verdictOf(text);
  const missing = untestedMessage(untested(text, cases));
  if (!missing) return v;
  return { kind: 'problems', text: v.kind === 'problems' ? `${v.text}\n\n${missing}` : missing };
}

/** The verdict without the cases. A requirement marked NOT MET counts as a problem even when the list leaves it out. */
function verdictOf(text: string): Verdict {
  const head = [...text.matchAll(/^[ \t#*]*PROBLEMS\b[ \t*:]*/gm)].at(-1);
  const list = head ? text.slice(head.index + head[0].length).trim() : '';
  const unmet = (head ? text.slice(0, head.index) : text).split('\n').filter((l) => /^\s*[-*]/.test(l) && /\bNOT MET\b/.test(l));
  const numbered = list.search(/^[ \t*]*1[.)]/m);
  if (numbered >= 0) return { kind: 'problems', text: cut(list.slice(numbered).trim(), REVIEW.verdictChars) };
  if (unmet.length) return { kind: 'problems', text: cut(unmet.map((l) => l.trim()).join('\n'), REVIEW.verdictChars) };
  return /\bNO PROBLEMS\b/i.test(text) ? { kind: 'clean' } : { kind: 'unusable' };
}

/** A line for each Python version a review speaks of that is not the one installed: nothing it says about it was run. */
export function unseenVersions(verdict: string, here: string[]): string {
  const mine = here.join('\n').match(/^Python (\d+\.\d+)/m)?.[1];
  if (!mine) return '';
  const other = [...new Set([...verdict.matchAll(/\b(?:Python|CPython|py)[ -]?(\d\.\d+)/gi)].map((m) => m[1]!))].filter((x) => x !== mine).sort();
  return other.length ? `\n\nNote from parmanu: the review speaks of Python ${other.join(', ')}. Only ${mine} is installed here, so nothing it says about ${other.length > 1 ? 'those versions' : 'that version'} was tested.` : '';
}

const FROM_MEMORY = 'What the reviewer says about a language, a library or another version may be from memory and wrong, above all under ASSUMES. Run something that shows it before you change code because of it. If it cannot be shown here, follow the request, and do not let the fix depend on it.';

export const midwayMessage = (verdict: string, minutesLeft: number) =>
  `REVIEW while you work. You have about ${minutesLeft} minutes left. A reviewer with a fresh view, who did not write this code, checked what is there so far against the request. What they found:

${verdict}

Take these in order. Confirm each one first: run what the reviewer ran, or read the lines named. Fix it if it is real; if the request or the code shows the reviewer is wrong, leave the code as it is. ${FROM_MEMORY} Do not undo work that is right, and start nothing large that the request does not ask for. Then finish what is still missing, run the tests, and call finish before the time is up.`;

export const reviewMessage = (verdict: string) =>
  `REVIEW before finishing. A reviewer with a fresh view, who did not write this code, checked it against the request. The work is not finished yet. What they found:

${verdict}

Take these in order. Confirm each one yourself first: run what the reviewer ran, or read the lines named. Fix it if it is real. If the request or the code shows the reviewer is wrong, leave the code as it is and say why in one sentence. ${FROM_MEMORY} Do not undo work that is right. Then run the tests again and call finish.`;

/** Git commands that change the repository's own state, which putting the files back would not undo. */
const GIT_WRITES = /\bgit\b(\s+-\S+(\s+[^\s-]\S*)?)*\s+(add|am|apply|branch|checkout|cherry-pick|clean|commit|fetch|gc|merge|mv|pull|push|rebase|reset|restore|revert|rm|stash|switch|tag|update-ref|worktree)\b/;
export const refuseForReview = (cmd: string): string | null =>
  GIT_WRITES.test(cmd) ? 'Refused: the review must not change the repository. To see the original code use `git show HEAD:<path>` or `git diff`.' : null;

export type Tree = Map<string, Buffer | null>;

/** Every changed file, byte for byte (null: deleted). */
export function saveTree(root: string, base: string): Tree {
  const t: Tree = new Map();
  for (const f of changedFiles(root, base)) t.set(f, existsSync(join(root, f)) ? readFileSync(join(root, f)) : null);
  return t;
}

/** Undoes whatever the reviewer's commands did to the project's files. Returns the files put back. */
export function putBack(root: string, base: string, saved: Tree): string[] {
  const extra = changedFiles(root, base).filter((f) => !saved.has(f));
  revertFiles(root, base, extra);
  const back = [...extra];
  for (const [f, want] of saved) {
    const abs = join(root, f);
    const now = existsSync(abs) ? readFileSync(abs) : null;
    if (want === null ? now === null : now !== null && now.equals(want)) continue;
    if (want === null) rmSync(abs, { force: true });
    else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, want);
    }
    back.push(f);
  }
  return back.sort();
}

export const treeHash = (t: Tree): string => String(Bun.hash([...t].map(([f, b]) => `${f}:${b ? Bun.hash(b) : '-'}`).join('\n')));
