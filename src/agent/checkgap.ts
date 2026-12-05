/**
 * A standalone check script that stops at its first failing assertion hides every assertion after it: they never ran
 * on the original code, so nobody saw them fail. sphinx-8035, gn4: part 1 of the check failed, the fix made part 1
 * pass, part 2 passed without ever being seen failing, and it did not test the fix. This finds assertions below the
 * line where the script stopped, so the model can be told to make each one able to fail on its own.
 */
const SCRIPT = /^(?:timeout\s+\d+\s+)?python3?(?:\s+-\S+)*\s+(\S+\.py)\b/;
const RUNNER = /pytest|runtests|bin\/test|unittest/;
const ASSERT = /^\s*assert\b|\.assert\w*\(/;

/** Line numbers (1-based) and text of assertions after the point the script stopped; empty when none or not a script. */
export function assertGap(cmd: string, code: number, output: string, read: (path: string) => string | null): { line: number; text: string }[] {
  if (code === 0 || code === 124 || RUNNER.test(cmd)) return [];
  const m = SCRIPT.exec(cmd.trim());
  if (!m) return [];
  const script = m[1].replace(/^\.\//, '');
  const name = script.split('/').pop()!;
  let stop = 0;
  for (const f of output.matchAll(/File "([^"]+)", line (\d+)/g)) {
    if (f[1].replace(/\\/g, '/').split('/').pop() === name) stop = Number(f[2]);
  }
  if (!stop) return [];
  const src = read(script);
  if (src === null) return [];
  const lines = src.replace(/\r/g, '').split('\n');
  const out: { line: number; text: string }[] = [];
  for (let i = stop; i < lines.length; i++) {
    if (ASSERT.test(lines[i])) out.push({ line: i + 1, text: lines[i].trim() });
  }
  return out;
}

export function gapNote(script: string, gap: { line: number; text: string }[]): string {
  if (!gap.length) return '';
  const shown = gap.slice(0, 4).map((g) => `line ${g.line}: ${g.text.slice(0, 100)}`).join('; ');
  return `\n\nNote: the script stopped at its first failure, so ${gap.length} later assertion${gap.length > 1 ? 's' : ''} in ${script} never ran on the original code (${shown}). An assertion never seen failing may not test anything. Make each one able to fail on its own (separate checks, or collect failures and report them all before exiting), or remove the ones the task does not need, then call set_check again.`;
}

export const scriptOf = (cmd: string) => SCRIPT.exec(cmd.trim())?.[1].replace(/^\.\//, '') ?? '';
