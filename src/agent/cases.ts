/**
 * The cases a request names, listed before any code is written by a conversation that has seen only the request. The
 * 35B once built a feature that had to work between two libraries "in both directions" and tested it inside one. The
 * fresh reviewer saw that, but at minute 42 of 60: the builder ran out of time. So the list comes first, the builder
 * works to it, and the reviewer goes through the same list at the end.
 *
 * Opt-in: over six real tasks the 35B did no better with it (13 of 18 against 14, one attempt each). It covered both
 * directions at last, but on another task the model built only for the examples on the list, not for the whole rule.
 */
export const CASES = {
  turns: 6,
  thinkBudget: 4_000,
  maxTokens: 8_000,
  capMs: 4 * 60_000,
  /** A run shorter than this starts without a list. */
  minWallMs: 15 * 60_000,
  max: 16,
  caseChars: 600,
};

/** ANU_CASES=1 turns the list on, together with ANU_REVIEW=1. */
export const casesFromEnv = (env: Record<string, string | undefined>): boolean => env.ANU_CASES === '1';

export const CASES_SYSTEM = `You are the tester on a team. Before anyone writes code, you list the cases a request asks for, so that each one gets a test.
You can read files and search. You do not write code or change anything.`;

const FORM = `CASES
1. <the situation> -> <what must happen>
2. ...

If the request asks for no behaviour a test could show, write NONE under CASES.`;

export const casesRequest = (task: string): string => `# The request
${task}

# What to do
Read the request to the end, notes and comments included. If it names a file that describes the work, read that file. Look at the code only as far as you need to understand the words of the request.
Then list the cases that must work, each as something a test can go through:
- One case for each behaviour, option, kind of input and error the request names.
- Where the request says something holds for several kinds of thing, in both directions, or with and without an option, write one case for each combination, naming both sides.
- A rule about errors, cancelling or cleaning up has to hold in those combinations too. Add a case for the combination where the two sides differ most.
- Only what the request asks for. Leave out docs, changelog, types and style, and do not say how to build it.
At most ${CASES.max} cases, the ones most easily forgotten first. Answer without calling a tool, in exactly this form:

${FORM}`;

export const CASES_NOW = `Give the list now from what you have read, without calling a tool, in this form:\n\n${FORM}`;

/** The listed cases, [] for NONE, or null when the answer is not in the form. */
export function parseCases(raw: string): string[] | null {
  const text = raw.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/\r\n/g, '\n');
  const head = [...text.matchAll(/^[ \t#*]*CASES\b[ \t*:]*/gm)].at(-1);
  if (!head) return null;
  const list = text.slice(head.index + head[0].length);
  const cases = [...list.matchAll(/^[ \t*]*\d+[.)][ \t*]*(\S.*)$/gm)].map((m) => m[1]!.trim().slice(0, CASES.caseChars)).slice(0, CASES.max);
  return cases.length ? cases : /^\s*NONE\b/.test(list) ? [] : null;
}

export const numbered = (cases: string[]): string => cases.map((c, i) => `${i + 1}. ${c}`).join('\n');

/** What the builder reads under its task. */
export const casesNote = (cases: string[]): string =>
  cases.length
    ? `\n\n# Cases to test
Someone who has read only the request, not the code, listed what must work:
${numbered(cases)}

Each case needs a test that really goes through it. Write a case's test together with its code, and start with the cases that combine two things: a design that works for one side alone may have to change. Give anything that could hang a time limit. A test that hangs or fails points at the code first, so find out why before you narrow or drop the test. The request decides: if a case contradicts it, follow the request, and what the request asks for beyond this list still counts. Before the work is accepted, a reviewer goes through this same list.`
    : '';

/** The part of the reviewer's instructions about the list. */
export const casesForReview = (cases: string[]): string => `# Cases the request names
${numbered(cases)}
For each one, find the test that really goes through it; a test of only one half of a combination does not count. Run every case without a test yourself, one at a time, each with a limit of 30 seconds. A case that hangs is a problem to report, not one you could not check.`;

export const CASES_FORM = `CASES
<number>. TEST <file and test name>, or NO TEST <what happened when you ran the case yourself>
`;

/** The cases the reviewer marked NO TEST, with what it wrote about each. */
export function untested(answer: string, cases: string[]): string[] {
  const heads = [...answer.matchAll(/^[ \t#*]*(CASES|PROBLEMS)\b.*$/gm)];
  const from = heads.filter((h) => h[1] === 'CASES').at(-1);
  if (!from) return [];
  const to = heads.find((h) => h.index > from.index)?.index ?? answer.length;
  const out = new Map<number, string>();
  for (const m of answer.slice(from.index, to).matchAll(/^[ \t*-]*(\d+)[.):]?[ \t*]*(\S.*)$/gm)) {
    const n = Number(m[1]);
    const no = m[2]!.match(/\bNO TEST\b[*:,.\s-]*(.*)$/);
    if (no && cases[n - 1]) out.set(n, `- ${cases[n - 1]}${no[1] ? `\n  Reviewer: ${no[1].slice(0, 400)}` : ''}`);
  }
  return [...out.values()];
}

export const untestedMessage = (missing: string[]): string =>
  missing.length
    ? `CASES WITHOUT A TEST
${missing.join('\n')}
Write a test for each, run it with a time limit, and fix the code where it fails or hangs. Do this before formatting, wording and other small things.`
    : '';
