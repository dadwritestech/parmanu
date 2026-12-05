import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findBinary, hostKey, missingMessage, packageFor } from '../bin/launch.js';
import { launcherTable, TARGETS } from '../scripts/targets';
import { VERSION } from '../src/version';

const root = join(import.meta.dir, '..');

describe('launcher', () => {
  test('its target table is a copy of scripts/targets.ts', () => {
    const src = readFileSync(join(root, 'bin', 'launch.js'), 'utf8').replace(/\r\n/g, '\n');
    const between = src.split('// targets:begin')[1]!.split('// targets:end')[0]!;
    expect(between.split('\n').filter((l) => l.startsWith('const TARGETS'))).toEqual([launcherTable()]);
  });

  test('host keys add -musl only for musl', () => {
    expect(hostKey('win32', 'x64', false)).toBe('win32-x64');
    expect(hostKey('linux', 'arm64', true)).toBe('linux-arm64-musl');
  });

  test('every target key maps to its package; others to null', () => {
    for (const t of TARGETS) expect(packageFor(t.key)).toBe(t.pkg);
    expect(packageFor('freebsd-x64')).toBeNull();
  });

  test('no-binary messages name the target and the bun fallback', () => {
    const unknown = missingMessage('freebsd-x64');
    expect(unknown).toContain('no prebuilt binary for freebsd-x64');
    expect(unknown).toContain('win32-x64, win32-arm64');
    expect(unknown).toContain('bunx --bun parmanu');
    const missing = missingMessage('win32-x64');
    expect(missing).toContain('@parmanu/cli-win32-x64 (the prebuilt binary for win32-x64) is not installed');
    expect(missing).toContain('bunx --bun parmanu');
  });

  test('findBinary is null when the platform package is not installed', () => {
    expect(findBinary('win32-x64')).toBeNull();
    expect(findBinary('freebsd-x64')).toBeNull();
  });

  test('under bun, anu.js runs the TypeScript source', () => {
    const p = Bun.spawnSync([process.execPath, join(root, 'bin', 'anu.js'), '--version'], { cwd: root });
    expect(p.stdout.toString().trim()).toBe(VERSION);
    expect(p.exitCode).toBe(0);
  });

  test('under node with no binary installed, anu.js explains and exits 1', () => {
    const node = Bun.which('node');
    if (!node) return;
    const p = Bun.spawnSync([node, join(root, 'bin', 'anu.js'), '--version'], { cwd: root });
    expect(p.exitCode).toBe(1);
    expect(p.stderr.toString()).toContain('bunx --bun parmanu');
  });
});