import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runShell } from '../tools/shell';
import { listFiles } from '../tools/walk';
import { parseJUnitXmlDir, parseTestOutput, type TestReport } from './runners';

export type VerifySource = 'config' | 'rules' | 'detected' | 'guess' | 'user';

export interface VerifyCmd {
  cmd: string;
  source: VerifySource;
}

export interface VerifyRun {
  cmd: string;
  code: number;
  output: string;
  report: TestReport | null;
  timedOut: boolean;
}

function fromConfig(root: string): string | null {
  const p = join(root, 'anu.toml');
  if (!existsSync(p)) return null;
  try {
    const v = (Bun.TOML.parse(readFileSync(p, 'utf8')) as Record<string, unknown>).verify;
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

function fromRules(text: string): string | null {
  const m = text.match(/`([^`\n]*\b(?:test|tests|pytest|ctest)\b[^`\n]*)`/);
  return m ? m[1].trim() : null;
}

function detect(root: string): string | null {
  const has = (f: string) => existsSync(join(root, f));
  if (has('package.json')) {
    try {
      const t = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))?.scripts?.test;
      if (typeof t === 'string' && !t.includes('no test specified')) return 'npm test';
    } catch {
      /* fall through to other detectors */
    }
  }
  if (has('Cargo.toml')) return 'cargo test';
  if (has('go.mod')) return 'go test -v ./...';
  if (has('gradlew')) return './gradlew test --offline';
  if (has('build.gradle') || has('build.gradle.kts')) return 'gradle test --offline';
  if (has('CMakeLists.txt')) return 'cmake -S . -B build && cmake --build build && ctest --test-dir build --output-on-failure';
  if (has('pytest.ini') || has('pyproject.toml') || listFiles(root, 2000).some((f) => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(f))) {
    return 'python -m pytest -rA';
  }
  return null;
}

export function resolveVerifyCmd(root: string, o: { rulesText?: string; guess?: string }): VerifyCmd | null {
  const c = fromConfig(root);
  if (c) return { cmd: c, source: 'config' };
  const r = o.rulesText ? fromRules(o.rulesText) : null;
  if (r) return { cmd: r, source: 'rules' };
  const d = detect(root);
  if (d) return { cmd: d, source: 'detected' };
  if (o.guess?.trim()) return { cmd: o.guess.trim(), source: 'guess' };
  return null;
}

export async function runVerify(cmd: string, root: string, timeoutMs = 600_000): Promise<VerifyRun> {
  const started = Date.now();
  const r = await runShell(cmd, root, timeoutMs);
  const report = parseTestOutput(r.output) ?? parseJUnitXmlDir(join(root, 'build', 'test-results'), started);
  return { cmd, code: r.code, output: r.output, report, timedOut: r.timedOut };
}
