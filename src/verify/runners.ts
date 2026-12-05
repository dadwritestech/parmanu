import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface TestReport {
  framework: string;
  collected: number;
  passed: number;
  failed: number;
  failureText: string;
}

const FAILURE_LINE = /(\bFAIL(ED)?\b|\bnot ok\b|Error\b|\bassert|[Ee]xpected|panicked|✕|^E\s)/;

/** Lines that look like failures plus the 4 lines after each, capped at 80 lines. */
function failureLines(output: string): string {
  const lines = output.split(/\r?\n/);
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (FAILURE_LINE.test(l)) for (let j = i; j < Math.min(lines.length, i + 5); j++) keep.add(j);
  });
  return [...keep]
    .sort((a, b) => a - b)
    .slice(0, 80)
    .map((i) => lines[i])
    .join('\n');
}

const num = (s: string | undefined) => (s ? Number(s) : 0);
const report = (framework: string, collected: number, passed: number, failed: number, output: string): TestReport => ({
  framework,
  collected,
  passed,
  failed,
  failureText: failed > 0 ? failureLines(output) : '',
});

type Adapter = (out: string) => TestReport | null;

const pytest: Adapter = (out) => {
  const summaries = [...out.matchAll(/^=+ (.*?) in [\d.]+s\b.*=+\s*$/gm)];
  if (summaries.length === 0) return null;
  const s = summaries.at(-1)![1];
  const get = (k: string) => num(s.match(new RegExp(`(\\d+) ${k}`))?.[1]);
  const passed = get('passed');
  const failed = get('failed') + get('errors?');
  const collectedLine = out.match(/collected (\d+) items?/);
  const collected = collectedLine ? Number(collectedLine[1]) : passed + failed + get('skipped');
  return report('pytest', collected, passed, failed, out);
};

const cargo: Adapter = (out) => {
  const rs = [...out.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed/g)];
  if (rs.length === 0) return null;
  const passed = rs.reduce((n, m) => n + Number(m[1]), 0);
  const failed = rs.reduce((n, m) => n + Number(m[2]), 0);
  return report('cargo', passed + failed, passed, failed, out);
};

const jest: Adapter = (out) => {
  const m = out.match(/^Tests:\s+(.*?)(\d+) total/m);
  if (!m) return null;
  const failed = num(m[1].match(/(\d+) failed/)?.[1]);
  const passed = num(m[1].match(/(\d+) passed/)?.[1]);
  return report('jest', Number(m[2]), passed, failed, out);
};

const vitest: Adapter = (out) => {
  const m = out.match(/^\s*Tests\s+(.*?)\((\d+)\)\s*$/m);
  if (!m) return null;
  const failed = num(m[1].match(/(\d+) failed/)?.[1]);
  const passed = num(m[1].match(/(\d+) passed/)?.[1]);
  return report('vitest', Number(m[2]), passed, failed, out);
};

const tap: Adapter = (out) => {
  const t = out.match(/^# tests (\d+)/m);
  if (!t) return null;
  const passed = num(out.match(/^# pass (\d+)/m)?.[1]);
  const failed = num(out.match(/^# fail (\d+)/m)?.[1]);
  return report('tap', Number(t[1]), passed, failed, out);
};

const catch2: Adapter = (out) => {
  const all = out.match(/All tests passed \(\d+ assertions? in (\d+) test cases?\)/);
  if (all) return report('catch2', Number(all[1]), Number(all[1]), 0, out);
  const m = out.match(/test cases:\s+(\d+)\s*\|\s*(\d+) passed\s*\|\s*(\d+) failed/);
  if (!m) return null;
  return report('catch2', Number(m[1]), Number(m[2]), Number(m[3]), out);
};

const ctest: Adapter = (out) => {
  const m = out.match(/\d+% tests passed, (\d+) tests? failed out of (\d+)/);
  if (!m) return null;
  const failed = Number(m[1]);
  const total = Number(m[2]);
  return report('ctest', total, total - failed, failed, out);
};

const go: Adapter = (out) => {
  const pass = (out.match(/^\s*--- PASS: /gm) ?? []).length;
  const fail = (out.match(/^\s*--- FAIL: /gm) ?? []).length;
  if (pass + fail === 0) return null;
  return report('go', pass + fail, pass, fail, out);
};

const gradle: Adapter = (out) => {
  const pass = (out.match(/^.+ > .+ PASSED\s*$/gm) ?? []).length;
  const fail = (out.match(/^.+ > .+ FAILED\s*$/gm) ?? []).length;
  if (pass + fail === 0) return null;
  return report('gradle', pass + fail, pass, fail, out);
};

const ADAPTERS: Adapter[] = [pytest, cargo, jest, vitest, tap, catch2, ctest, go, gradle];

export function parseTestOutput(output: string): TestReport | null {
  for (const a of ADAPTERS) {
    const r = a(output);
    if (r) return r;
  }
  return null;
}

/** Reads JUnit XML files modified at or after `sinceMs` (Gradle writes them to build/test-results). */
export function parseJUnitXmlDir(dir: string, sinceMs: number): TestReport | null {
  if (!existsSync(dir)) return null;
  let found = false;
  let collected = 0;
  let failed = 0;
  let skipped = 0;
  const failures: string[] = [];
  for (const f of new Bun.Glob('**/*.xml').scanSync({ cwd: dir })) {
    const p = join(dir, f);
    if (statSync(p).mtimeMs < sinceMs) continue;
    const xml = readFileSync(p, 'utf8');
    for (const m of xml.matchAll(/<testsuite\b([^>]*)>/g)) {
      found = true;
      const attr = (k: string) => num(m[1].match(new RegExp(`\\b${k}="(\\d+)"`))?.[1]);
      collected += attr('tests');
      failed += attr('failures') + attr('errors');
      skipped += attr('skipped');
    }
    for (const m of xml.matchAll(/<(failure|error)\b[^>]*message="([^"]*)"/g)) failures.push(m[2]);
  }
  if (!found) return null;
  return { framework: 'junit', collected, passed: collected - failed - skipped, failed, failureText: failures.join('\n') };
}

export function condenseFailures(r: TestReport | null, output: string, maxChars = 1500): string {
  const src = r?.failureText?.trim() || output.split(/\r?\n/).slice(-60).join('\n');
  return src.length <= maxChars ? src : `${src.slice(0, maxChars)}\n[...]`;
}
