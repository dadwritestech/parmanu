/**
 * How many tests passed, read from a test runner's output. The race ranks near-misses by it, the agent sees its
 * progress in it, and the stall shift needs it as proof that turns are not helping. Null when the output shows no
 * count (a compile error, or a runner we do not know): that is worse than any count, including 0 of N.
 */
export interface TestCount {
  passed: number;
  total: number;
}

const num = (m: RegExpMatchArray | null | undefined, i = 1) => (m?.[i] ? Number(m[i]) : 0);

export function testCount(output: string): TestCount | null {
  // jest: "Tests:       2 failed, 1 skipped, 8 passed, 11 total"
  const jest = output.match(/^Tests:\s+(.*\b(\d+) total)\s*$/m);
  if (jest) {
    const passed = num(jest[1].match(/(\d+) passed/));
    return { passed, total: Number(jest[2]) };
  }
  // cargo: one "test result:" line per test binary; sum them.
  // A binary that crashes (SIGSEGV in unsafe code) prints no result line, so its per-test lines count when they say more.
  const cargo = [...output.matchAll(/^test result: \w+\. (\d+) passed; (\d+) failed/gm)];
  const ok = output.match(/^test .+ \.\.\. ok$/gm)?.length ?? 0;
  const bad = output.match(/^test .+ \.\.\. FAILED$/gm)?.length ?? 0;
  if (cargo.length || ok + bad) {
    const passed = cargo.reduce((s, m) => s + Number(m[1]), 0);
    const total = passed + cargo.reduce((s, m) => s + Number(m[2]), 0);
    return ok + bad > total ? { passed: ok, total: ok + bad } : { passed, total };
  }
  // pytest: "==== 3 failed, 7 passed, 1 error in 0.12s ====" (also "7 passed in 0.1s")
  const py = output.match(/^=+ (.*\b(?:passed|failed|errors?)\b.*) in [\d.]+s\b.*=+\s*$/m);
  if (py) {
    const passed = num(py[1].match(/(\d+) passed/));
    const bad = num(py[1].match(/(\d+) failed/)) + num(py[1].match(/(\d+) errors?/));
    return { passed, total: passed + bad };
  }
  // catch2: "All tests passed (12 assertions in 5 test cases)" or "test cases: 5 | 3 passed | 2 failed"
  const allOk = output.match(/All tests passed \(\d+ assertions? in (\d+) test cases?\)/);
  if (allOk) return { passed: Number(allOk[1]), total: Number(allOk[1]) };
  const catch2 = output.match(/^test cases:\s+(\d+) \|\s+(?:(\d+) passed \|\s+)?(\d+) failed/m);
  if (catch2) return { passed: num(catch2, 2), total: Number(catch2[1]) };
  // ctest: "80% tests passed, 1 tests failed out of 5"
  const ctest = output.match(/\d+% tests passed, (\d+) tests? failed out of (\d+)/);
  if (ctest) return { passed: Number(ctest[2]) - Number(ctest[1]), total: Number(ctest[2]) };
  // gradle: "10 tests completed, 2 failed"
  const gradle = output.match(/(\d+) tests? completed, (\d+) failed/);
  if (gradle) return { passed: Number(gradle[1]) - Number(gradle[2]), total: Number(gradle[1]) };
  // node --test: "ℹ tests 2 / ℹ pass 1 / ℹ fail 1" (spec reporter) or "# tests 2" (TAP)
  const node = output.match(/^(?:ℹ|#) tests (\d+)\s*$/m);
  const nodePass = output.match(/^(?:ℹ|#) pass (\d+)\s*$/m);
  if (node && nodePass) return { passed: Number(nodePass[1]), total: Number(node[1]) };
  // go test -v: one line per test and subtest.
  const goPass = output.match(/^\s*--- PASS: /gm)?.length ?? 0;
  const goFail = output.match(/^\s*--- FAIL: /gm)?.length ?? 0;
  if (goPass + goFail) return { passed: goPass, total: goPass + goFail };
  return null;
}

/**
 * A rank for a test run: higher is closer to passing. Exit 0 beats everything; a count beats no count; among counts,
 * the share passed decides, then the number passed.
 */
export function testScore(code: number, output: string): number {
  if (code === 0) return 3;
  const c = testCount(output);
  if (!c || c.total === 0) return 0;
  return 1 + c.passed / c.total + Math.min(c.passed, 999) / 1e6;
}

/**
 * Whether run A is closer to passing than run B. When both have counts with different totals, the smaller run is
 * usually hiding tests behind a compile error, so shares mislead (4/6 is not ahead of 4/33): compare tests passed.
 */
export function testAhead(codeA: number, outA: string, codeB: number, outB: string): boolean {
  const a = codeA === 0 ? null : testCount(outA);
  const b = codeB === 0 ? null : testCount(outB);
  if (a && b && a.total > 0 && b.total > 0 && a.total !== b.total) return a.passed > b.passed;
  return testScore(codeA, outA) > testScore(codeB, outB);
}

/** "7/12 tests pass" or null; with `before`, adds the change since then. */
export function countLine(now: TestCount | null, before?: TestCount | null): string | null {
  if (!now) return null;
  const base = `${now.passed}/${now.total} tests pass`;
  if (!before) return base;
  const d = now.passed - before.passed;
  return d === 0 ? `${base} (no change)` : `${base} (${d > 0 ? '+' : ''}${d} since the last run)`;
}
