import type { ShellResult } from '../tools/shell';

/**
 * Failing test ids in runner output: pytest (summary lines and -v lines), unittest and Django's runner, sympy's
 * bin/test section headers, node:test, vitest, jest, mocha, go and cargo. Names only have to be consistent between two runs
 * of the same command.
 */
const PATTERNS = [
  /^(?:FAILED|ERROR) (\S+::\S+)/gm,
  /^(\S+::\S+) (?:FAILED|ERROR)\b/gm,
  /^(?:FAIL|ERROR): (\S+ \([^)\n]+\))/gm,
  /^_{3,} (\S+\.py:\S+) _{3,}$/gm,
  // pytest, a test file that cannot be imported
  /^ERROR (\S+\.py)(?= - |$)/gm,
  // node:test, spec and TAP reporters
  /^\s*✖ (.+?) \(\d[\d.]*ms\)$/gm,
  /^\s*not ok \d+ - (.+?)(?: # .*)?$/gm,
  // vitest " FAIL  file > suite > test", and jest "  ● suite › test"
  /^ ?FAIL {2}(\S.* > .+?)$/gm,
  /^ {2}● (.+ › .+)$/gm,
  // go test, and cargo
  /^\s*--- FAIL: (\S+)/gm,
  /^test (\S+) \.\.\. FAILED$/gm,
];

export function failingTests(out: string): Set<string> {
  const s = new Set<string>();
  const text = out.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');
  for (const re of PATTERNS) for (const m of text.matchAll(re)) s.add(m[1]);
  // mocha lists its failures after the count, each name over several lines: "  1) suite", "       test:", an empty line.
  const mocha = text.match(/^ *\d+ failing\n/m);
  if (mocha) for (const m of text.slice(mocha.index).matchAll(/^ {2}\d+\) ([\s\S]+?):\n\n/gm)) s.add(m[1].trim().replace(/\s*\n\s*/g, ' > '));
  return s;
}

const list = (xs: string[], n = 20) => xs.slice(0, n).map((x) => `  ${x}`).join('\n') + (xs.length > n ? `\n  [${xs.length - n} more]` : '');
const tail = (s: string, n: number) => (s.length > n ? `[...]\n${s.slice(-n)}` : s).trim();

/** Compares one test command run on the original code (before) with the current code (after). */
export function compareRuns(cmd: string, before: ShellResult, after: ShellResult): string {
  const b = failingTests(before.output);
  const a = failingTests(after.output);
  const head = `Ran \`${cmd}\` on the original code (exit ${before.code}) and with your change (exit ${after.code}).`;
  if (before.timedOut || after.timedOut) return `${head}\nIt timed out; run fewer tests (one module or class).\n${tail(after.output, 1500)}`;
  if (!a.size && !b.size) {
    if (before.code === after.code) return `${head}\nSame result on both. No test failures were found in the output.\n${tail(after.output, 600)}`;
    return `${head}\nThe exit codes differ, and no test names could be read from the output.\nOriginal code:\n${tail(before.output, 1200)}\nWith your change:\n${tail(after.output, 1200)}`;
  }
  const newly = [...a].filter((t) => !b.has(t)).sort();
  const fixed = [...b].filter((t) => !a.has(t)).sort();
  const both = [...a].filter((t) => b.has(t)).length;
  const parts = [head];
  parts.push(newly.length ? `Newly failing with your change (${newly.length}); fix the code, not the tests:\n${list(newly)}` : 'Newly failing with your change: none.');
  if (fixed.length) parts.push(`Fixed by your change (${fixed.length}):\n${list(fixed)}`);
  if (both) parts.push(`Failing on the original code too (${both}): not caused by your change; ignore them.`);
  if (newly.length) parts.push(`Output with your change:\n${tail(after.output, 2000)}`);
  return parts.join('\n');
}
