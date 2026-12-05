import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseReleaseArgs, npmReadme, publishCommands, runtimePackage, secretFiles, selectTargets, versionProblem, withTable } from '../scripts/release';
import { launcherTable, TARGETS } from '../scripts/targets';

describe('release helpers', () => {
  test('arguments: defaults, --tag, repeated --skip, and the test-only flags', () => {
    expect(parseReleaseArgs([], '/r')).toEqual({ tag: null, skip: [], only: null, checks: true, dryRun: true, out: resolve('/r', 'dist', 'npm'), pkg: null });
    expect(parseReleaseArgs(['--package', 'safety'], '/r').pkg).toBe('safety');
    const a = parseReleaseArgs(['--tag', 'next', '--skip', 'win32-arm64', '--skip', 'linux-arm64-musl', '--no-checks', '--no-dry-run', '--only', 'win32-x64', '--out', '/tmp/o'], '/r');
    expect(a).toEqual({ tag: 'next', skip: ['win32-arm64', 'linux-arm64-musl'], only: 'win32-x64', checks: false, dryRun: false, out: resolve('/tmp/o'), pkg: null });
  });

  test('runtime package: bun --target names map to @oven/bun-* on npm (arm64 is aarch64 there)', () => {
    expect(runtimePackage('bun-windows-arm64')).toEqual({
      name: '@oven/bun-windows-aarch64',
      exe: 'bun.exe',
    });
    expect(runtimePackage('bun-linux-arm64-musl')).toEqual({ name: '@oven/bun-linux-aarch64-musl', exe: 'bun' });
    expect(runtimePackage('bun-darwin-x64')).toEqual({ name: '@oven/bun-darwin-x64', exe: 'bun' });
  });

  test('targets: all, minus --skip, only --only; unknown keys are refused', () => {
    expect(selectTargets({ skip: [], only: null })).toEqual(TARGETS);
    expect(selectTargets({ skip: ['win32-arm64'], only: null }).map((t) => t.key)).not.toContain('win32-arm64');
    expect(selectTargets({ skip: [], only: 'darwin-arm64' }).map((t) => t.key)).toEqual(['darwin-arm64']);
    expect(() => selectTargets({ skip: ['beos-x64'], only: null })).toThrow('unknown target beos-x64');
  });

  test('version check compares package.json with src/version.ts', () => {
    expect(versionProblem('0.4.13', "export const VERSION = '0.4.13';\n")).toBeNull();
    expect(versionProblem('0.4.14', "export const VERSION = '0.4.13';\n")).toBe('package.json is 0.4.14 but src/version.ts is 0.4.13');
    expect(versionProblem('0.4.13', 'nothing here')).toBe('src/version.ts has no VERSION');
  });

  test('withTable rewrites only the launcher table line', () => {
    const src = 'a\n// targets:begin\nconst TARGETS = [];\n// targets:end\nb\n';
    expect(withTable(src)).toBe(`a\n// targets:begin\n${launcherTable()}\n// targets:end\nb\n`);
  });

  test('secretFiles finds env files, keys and pem files anywhere in a staged folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'parmanu-secrets-'));
    try {
      mkdirSync(join(dir, 'src', 'deep'), { recursive: true });
      for (const f of ['src/ok.ts', 'src/deep/.env.local', 'cert.pem', 'src/server.key', 'id_ed25519', 'src/keyboard.ts']) writeFileSync(join(dir, f), 'x');
      expect(secretFiles(dir).sort()).toEqual(['cert.pem', 'id_ed25519', 'src/deep/.env.local', 'src/server.key']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('publish commands: platform packages first, then parmanu, with the tag', () => {
    expect(publishCommands(['/o/cli-win32-x64', '/o/cli-linux-x64'], '/o/parmanu', 'next')).toEqual([
      'cd "/o/cli-win32-x64" && npm publish --access public --tag next',
      'cd "/o/cli-linux-x64" && npm publish --access public --tag next',
      'cd "/o/parmanu" && npm publish --access public --tag next',
    ]);
    expect(publishCommands([], '/o/parmanu', null)).toEqual(['cd "/o/parmanu" && npm publish --access public']);
  });
});

import { existsSync, readFileSync } from 'node:fs';
import { isMusl } from '../bin/launch.js';
import { binName, targetFor } from '../scripts/targets';
import { VERSION } from '../src/version';

describe('release, host target only', () => {
  test('stages a main package and a platform package that run under node and bun', () => {
    const root = join(import.meta.dir, '..');
    const host = targetFor(process.platform, process.arch, isMusl());
    if (!host) return;
    const out = mkdtempSync(join(tmpdir(), 'parmanu-release-'));
    try {
      const p = Bun.spawnSync([process.execPath, join(root, 'scripts', 'release.ts'), '--only', host.key, '--no-checks', '--no-dry-run', '--out', out], { cwd: root });
      const log = p.stdout.toString() + p.stderr.toString();
      expect(log).toContain('smoke test passed');
      expect(p.exitCode).toBe(0);
      expect(log).toContain(`cd "${join(out, `cli-${host.key}`)}" && npm publish --access public`);
      const pj = JSON.parse(readFileSync(join(out, 'parmanu', 'package.json'), 'utf8'));
      expect(pj.version).toBe(VERSION);
      expect(pj.optionalDependencies).toEqual({ [host.pkg]: VERSION });
      expect(existsSync(join(out, `cli-${host.key}`, 'bin', binName(host)))).toBe(true);
      expect(existsSync(join(out, 'parmanu', 'LICENSE'))).toBe(true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 300_000);
});
describe('npm README', () => {
  const src = [
    '# parmanu', '', 'Intro.', '', '## Install', '', 'You need bun.', '', '```', 'bun install', '```', '',
    '## Next', '', 'See [cloud](docs/cloud.md), [skills](docs/quickstart.md#skills-and-prompt-templates),',
    '[examples/extensions](examples/extensions), [bun](https://bun.sh) and [Settings](./docs/settings.md).', '',
  ].join('\n');
  const out = npmReadme(src, 'https://parmanu.dev');
  test('install section tells npm users to npm install, not to build from source', () => {
    expect(out).toContain('npm i -g parmanu');
    expect(out).not.toContain('bun install');
    expect(out).toContain('## Next');
  });
  test('docs links point at the site; links the site has no page for keep their text; absolute links stay', () => {
    expect(out).toContain('[cloud](https://parmanu.dev/docs/cloud/)');
    expect(out).toContain('[skills](https://parmanu.dev/docs/quickstart/#skills-and-prompt-templates)');
    expect(out).toContain('[Settings](https://parmanu.dev/docs/settings/)');
    expect(out).toContain('`examples/extensions`');
    expect(out).not.toContain('](examples/extensions)');
    expect(out).toContain('[bun](https://bun.sh)');
  });
});
