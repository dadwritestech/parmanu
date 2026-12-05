// site/install/install.sh and install.ps1, run for real against a local stand-in for registry.npmjs.org that
// serves a saved @parmanu/cli-* manifest and a small tarball built here.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TARGETS } from '../scripts/targets';

// Each case starts a real shell (and PowerShell takes a second or two to start).
setDefaultTimeout(30_000);

const root = join(import.meta.dir, '..');
const SH = join(root, 'site', 'install', 'install.sh');
const PS1 = join(root, 'site', 'install', 'install.ps1');
const fixture = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'registry-cli-linux-x64-0.4.14.json'), 'utf8'));

const work = mkdtempSync(join(tmpdir(), 'parmanu-install-'));
const requested: string[] = [];
let tgz: Buffer;
let server: ReturnType<typeof Bun.serve>;
let base = '';
let badIntegrity = false;

function buildTarball(): Buffer {
  const dir = join(work, 'pkg');
  mkdirSync(join(dir, 'package', 'bin'), { recursive: true });
  writeFileSync(join(dir, 'package', 'bin', 'anu'), '#!/bin/sh\necho fake anu\n');
  writeFileSync(join(dir, 'package', 'bin', 'anu.exe'), 'fake anu.exe');
  const r = Bun.spawnSync(['tar', '-czf', 'p.tgz', 'package'], { cwd: dir });
  if (r.exitCode !== 0) throw new Error(`tar failed: ${r.stderr}`);
  return readFileSync(join(dir, 'p.tgz'));
}

beforeAll(() => {
  tgz = buildTarball();
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = decodeURIComponent(new URL(req.url).pathname);
      requested.push(path);
      const m = path.match(/^\/@parmanu\/cli-([a-z0-9-]+)\/([^/]+)$/);
      if (m) {
        const integrity = badIntegrity ? fixture.dist.integrity : `sha512-${createHash('sha512').update(tgz).digest('base64')}`;
        const manifest = { ...fixture, name: `@parmanu/cli-${m[1]}`, dist: { ...fixture.dist, tarball: `${base}/t/cli-${m[1]}.tgz`, integrity } };
        return Response.json(manifest);
      }
      if (path.startsWith('/t/')) return new Response(tgz);
      return new Response('not found', { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  rmSync(work, { recursive: true, force: true });
});

// Async on purpose: a sync spawn would block the event loop, and the registry stand-in above could never answer.
async function run(cmd: string[], env: Record<string, string>) {
  const p = Bun.spawn(cmd, { env: { ...process.env, PARMANU_REGISTRY: base, ...env }, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
}

const sh = (env: Record<string, string>) => run(['sh', SH], env);

const field = (out: string, k: string) => out.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1]?.trim();

describe('install.sh', () => {
  const cases: [string, string, string, string][] = [
    ['Linux', 'x86_64', 'glibc', 'linux-x64'],
    ['Linux', 'amd64', 'glibc', 'linux-x64'],
    ['Linux', 'aarch64', 'glibc', 'linux-arm64'],
    ['Linux', 'x86_64', 'musl', 'linux-x64-musl'],
    ['Linux', 'aarch64', 'musl', 'linux-arm64-musl'],
    ['Darwin', 'arm64', '', 'darwin-arm64'],
    ['Darwin', 'x86_64', '', 'darwin-x64'],
  ];

  test('every non-Windows target is reachable', () => {
    const keys = TARGETS.filter((t) => t.os !== 'win32').map((t) => t.key).sort();
    expect([...new Set(cases.map((c) => c[3]))].sort()).toEqual(keys);
  });

  for (const [os, arch, libc, key] of cases) {
    test(`${os} ${arch} ${libc || ''} -> ${key}`, async () => {
      const r = await sh({ PARMANU_OS: os, PARMANU_ARCH: arch, PARMANU_LIBC: libc, PARMANU_DRY_RUN: '1' });
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(field(r.out, 'target')).toBe(key);
      expect(field(r.out, 'version')).toBe('0.4.14');
      expect(field(r.out, 'tarball')).toBe(`${base}/t/cli-${key}.tgz`);
    });
  }

  test('asks for latest by default and for PARMANU_VERSION when set', async () => {
    requested.length = 0;
    await sh({ PARMANU_OS: 'Linux', PARMANU_ARCH: 'x86_64', PARMANU_LIBC: 'glibc', PARMANU_DRY_RUN: '1' });
    await sh({ PARMANU_OS: 'Linux', PARMANU_ARCH: 'x86_64', PARMANU_LIBC: 'glibc', PARMANU_DRY_RUN: '1', PARMANU_VERSION: '0.4.14' });
    expect(requested).toEqual(['/@parmanu/cli-linux-x64/latest', '/@parmanu/cli-linux-x64/0.4.14']);
  });

  test('an unsupported system fails with the npm fallback', async () => {
    const r = await sh({ PARMANU_OS: 'FreeBSD', PARMANU_ARCH: 'amd64', PARMANU_DRY_RUN: '1' });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('no prebuilt binary for FreeBSD');
    expect(r.err).toContain('npm i -g parmanu');
  });

  test('installs anu and parmanu after checking the tarball', async () => {
    const bin = join(work, 'bin-ok');
    const r = await sh({ PARMANU_OS: 'Linux', PARMANU_ARCH: 'x86_64', PARMANU_LIBC: 'glibc', PARMANU_BIN_DIR: bin, PATH: process.env.PATH! });
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(readFileSync(join(bin, 'anu'), 'utf8')).toContain('fake anu');
    expect(existsSync(join(bin, 'parmanu'))).toBe(true);
    expect(r.out).toContain('installed parmanu 0.4.14');
    expect(r.out).toContain('is not on your PATH');
  });

  test('refuses a tarball whose sha512 does not match', async () => {
    const bin = join(work, 'bin-bad');
    badIntegrity = true;
    try {
      const r = await sh({ PARMANU_OS: 'Linux', PARMANU_ARCH: 'x86_64', PARMANU_LIBC: 'glibc', PARMANU_BIN_DIR: bin });
      expect(r.code).not.toBe(0);
      expect(r.err).toContain('integrity check failed');
      expect(existsSync(join(bin, 'anu'))).toBe(false);
    } finally {
      badIntegrity = false;
    }
  });
});

const powershell = Bun.which('powershell') ?? Bun.which('pwsh');

describe.skipIf(!powershell)('install.ps1', () => {
  const ps = (env: Record<string, string>) => run([powershell!, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1], env);

  for (const [arch, key] of [['AMD64', 'win32-x64'], ['ARM64', 'win32-arm64']] as const) {
    test(`${arch} -> ${key}`, async () => {
      const r = await ps({ PARMANU_ARCH: arch, PARMANU_DRY_RUN: '1' });
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(field(r.out, 'target')).toBe(key);
      expect(field(r.out, 'version')).toBe('0.4.14');
      expect(field(r.out, 'tarball')).toBe(`${base}/t/cli-${key}.tgz`);
    });
  }

  // Installing extracts with Windows' own tar.exe, which pwsh on other systems doesn't have.
  test.skipIf(process.platform !== 'win32')('installs anu.exe and parmanu.exe after checking the tarball', async () => {
    const bin = join(work, 'ps-ok');
    const r = await ps({ PARMANU_ARCH: 'AMD64', PARMANU_BIN_DIR: bin });
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(readFileSync(join(bin, 'anu.exe'), 'utf8')).toBe('fake anu.exe');
    expect(readFileSync(join(bin, 'parmanu.exe'), 'utf8')).toBe('fake anu.exe');
    expect(r.out).toContain('installed parmanu 0.4.14');
  });

  test('refuses a tarball whose sha512 does not match', async () => {
    const bin = join(work, 'ps-bad');
    badIntegrity = true;
    try {
      const r = await ps({ PARMANU_ARCH: 'AMD64', PARMANU_BIN_DIR: bin });
      expect(r.code).not.toBe(0);
      expect(r.err + r.out).toContain('integrity check failed');
      expect(existsSync(join(bin, 'anu.exe'))).toBe(false);
    } finally {
      badIntegrity = false;
    }
  });
});
