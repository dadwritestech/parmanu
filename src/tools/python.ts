import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Windows ships `python3.exe` and `python.exe` in WindowsApps as aliases that open the Microsoft Store instead of
 * running anything. Models type `python3` by habit, so on a machine with a real `python` every such command opened
 * the Store and failed.
 */
export const isStoreStub = (p: string | null): boolean => !!p && /[\\/]WindowsApps[\\/]/i.test(p);

/** A `python3` script that runs the real interpreter, when `python3` is missing or the Store stub; else null. */
export function python3Shim(which: (name: string) => string | null): string | null {
  const p3 = which('python3');
  if (p3 && !isStoreStub(p3)) return null;
  const py = which('python');
  if (py && !isStoreStub(py)) return `#!/bin/sh\nexec "${py.replaceAll('\\', '/')}" "$@"\n`;
  const launcher = which('py');
  if (launcher && !isStoreStub(launcher)) return `#!/bin/sh\nexec "${launcher.replaceAll('\\', '/')}" -3 "$@"\n`;
  return null;
}

let shimDir: string | null | undefined;

/** On Windows, a directory holding the `python3` shim to put first on PATH, or null when none is needed. */
export function python3ShimDir(): string | null {
  if (shimDir !== undefined) return shimDir;
  shimDir = null;
  if (process.platform !== 'win32') return shimDir;
  const script = python3Shim((n) => Bun.which(n));
  if (!script) return shimDir;
  const dir = join(tmpdir(), `anu-py-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'python3'), script);
  return (shimDir = dir);
}

/** env with the shim directory first on PATH (Windows spells the key Path). */
export function withPython3(env: Record<string, string>): Record<string, string> {
  const dir = python3ShimDir();
  if (!dir) return env;
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: env[key] ? `${dir};${env[key]}` : dir };
}
