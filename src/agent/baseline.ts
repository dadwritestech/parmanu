import type { ShellResult } from '../tools/shell';

/**
 * Failing test ids in runner output: pytest (summary lines and -v lines), unittest and Django's runner, and sympy's
 * bin/test section headers. Names only have to be consistent between two runs of the same command.
 */
const PATTERNS = [
  /^(?:FAILED|ERROR) (\S+::\S+)/gm,
  /^(\S+::\S+) (?:FAILED|ERROR)\b/gm,
  /^(?:FAIL|ERROR): (\S+ \([^)\n]+\))/gm,
  /^_{3,} (\S+\.py:\S+) _{3,}$/gm,
];

export function failingTests(out: string): Set<string> {
  const s = new Set<string>();
  for (const re of PATTERNS) for (const m of out.matchAll(re)) s.add(m[1]);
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
