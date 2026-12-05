import { countLine, type TestCount, testCount } from './testcount';

/**
 * A header for test or build output, so a small model sees where it stands before the raw tail: how many tests pass
 * and the change since the last run, or, when nothing ran, the first compiler errors. The raw output stays below it;
 * the tail alone often shows only the last of many errors, and the root cause is the first.
 */
const ERROR_LINE = /\berror\b(\[\w+\])?:|\bError:|: error |^\s*error\b|SyntaxError|cannot find symbol|undefined reference|undefined: /i;

export function firstErrors(output: string, n = 3): string[] {
  const out: string[] = [];
  for (const raw of output.replace(/\r\n/g, '\n').split('\n')) {
    const l = raw.trim();
    if (!l || l.length > 300 || !ERROR_LINE.test(l) || out.includes(l)) continue;
    out.push(l);
    if (out.length >= n) break;
  }
  return out;
}

export function outputHeader(code: number, output: string, before?: TestCount | null): string {
  const now = testCount(output);
  const line = countLine(now, before);
  if (line) return `Summary: ${line}.\n`;
  if (code === 0) return '';
  const errs = firstErrors(output);
  return errs.length ? `No tests ran. First errors:\n${errs.map((e) => `  ${e}`).join('\n')}\n` : '';
}
