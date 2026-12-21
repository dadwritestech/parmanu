import { expect, test } from 'bun:test';
import { isStoreStub, python3Shim } from '../../src/tools/python';
import { python } from '../../src/libindex/extract';

const STUB = 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\python3.exe';
const REAL = 'C:\\Users\\u\\AppData\\Local\\Programs\\Python\\Python313\\python.exe';
const which = (m: Record<string, string>) => (n: string) => m[n] ?? null;

test('the Microsoft Store alias is recognised as a stub, a real install is not', () => {
  expect(isStoreStub(STUB)).toBe(true);
  expect(isStoreStub(REAL)).toBe(false);
  expect(isStoreStub(null)).toBe(false);
});

test('python3 that is missing or the Store stub gets a shim to the real python', () => {
  expect(python3Shim(which({ python: REAL }))).toBe(`#!/bin/sh\nexec "C:/Users/u/AppData/Local/Programs/Python/Python313/python.exe" "$@"\n`);
  expect(python3Shim(which({ python3: STUB, python: REAL }))).toContain('Python313/python.exe');
  expect(python3Shim(which({ python3: STUB, python: STUB.replace('python3', 'python'), py: 'C:\\Windows\\py.exe' }))).toBe(
    `#!/bin/sh\nexec "C:/Windows/py.exe" -3 "$@"\n`,
  );
});

test('no shim when python3 is real, or when there is no real python at all', () => {
  expect(python3Shim(which({ python3: REAL.replace('python.exe', 'python3.exe'), python: REAL }))).toBeNull();
  expect(python3Shim(which({ python3: STUB }))).toBeNull();
  expect(python3Shim(which({}))).toBeNull();
});

test('the library indexer never runs the Store stub', () => {
  const warm = python.warm!();
  expect(warm).toContain('WindowsApps');
  expect(warm).not.toContain('command -v python3 || command -v python');
});
