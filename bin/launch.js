// The parmanu launcher. Under bun it runs the TypeScript source; under Node it runs the prebuilt anu binary from the
// @parmanu/cli-<target> package npm installed for this machine. bin/anu.js calls run(); tests import the rest.
import { spawnSync } from 'node:child_process';
import { accessSync, chmodSync, constants } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// targets:begin (a copy of launcherTable() in scripts/targets.ts; tests/launcher.test.ts keeps them equal)
const TARGETS = [{"key":"win32-x64","pkg":"@parmanu/cli-win32-x64"},{"key":"win32-arm64","pkg":"@parmanu/cli-win32-arm64"},{"key":"darwin-arm64","pkg":"@parmanu/cli-darwin-arm64"},{"key":"darwin-x64","pkg":"@parmanu/cli-darwin-x64"},{"key":"linux-x64","pkg":"@parmanu/cli-linux-x64"},{"key":"linux-arm64","pkg":"@parmanu/cli-linux-arm64"},{"key":"linux-x64-musl","pkg":"@parmanu/cli-linux-x64-musl"},{"key":"linux-arm64-musl","pkg":"@parmanu/cli-linux-arm64-musl"}];
// targets:end

export function hostKey(platform, arch, musl) {
  return `${platform}-${arch}${musl ? '-musl' : ''}`;
}

/** True on musl Linux: Node reports no glibc runtime version there. */
export function isMusl() {
  if (process.platform !== 'linux') return false;
  try {
    return !process.report.getReport().header.glibcVersionRuntime;
  } catch {
    return false;
  }
}

export function packageFor(key) {
  const t = TARGETS.find((x) => x.key === key);
  return t ? t.pkg : null;
}

export function missingMessage(key) {
  const pkg = packageFor(key);
  const bun = 'or run it with bun 1.3+: bunx --bun parmanu';
  if (pkg) return `parmanu: ${pkg} (the prebuilt binary for ${key}) is not installed. Reinstall parmanu without --no-optional, ${bun}`;
  return `parmanu has no prebuilt binary for ${key}. Supported: ${TARGETS.map((x) => x.key).join(', ')}. You can still ${bun}`;
}

/** The installed binary for a target key, or null when its package is not installed. */
export function findBinary(key, from = import.meta.url) {
  const pkg = packageFor(key);
  if (!pkg) return null;
  try {
    const dir = dirname(createRequire(from).resolve(`${pkg}/package.json`));
    return join(dir, 'bin', key.startsWith('win32') ? 'anu.exe' : 'anu');
  } catch {
    return null;
  }
}

export async function run(args = process.argv.slice(2)) {
  if (process.versions.bun) {
    const { main } = await import('../src/cli.ts');
    return main(args, {
      out: (s) => console.log(s),
      err: (s) => console.error(s),
      env: process.env,
      cwd: process.cwd(),
      isTTY: Boolean(process.stdin.isTTY && process.stderr.isTTY),
    });
  }
  const key = hostKey(process.platform, process.arch, isMusl());
  const bin = findBinary(key);
  if (!bin) {
    process.stderr.write(`${missingMessage(key)}\n`);
    return 1;
  }
  // npm packs files from Windows without the executable bit; restore it once.
  if (process.platform !== 'win32') {
    try {
      accessSync(bin, constants.X_OK);
    } catch {
      try {
        chmodSync(bin, 0o755);
      } catch {}
    }
  }
  const r = spawnSync(bin, args, { stdio: 'inherit' });
  if (r.error) {
    process.stderr.write(`parmanu: could not start ${bin}: ${r.error.message}\n`);
    return 1;
  }
  if (r.signal) process.kill(process.pid, r.signal);
  return r.status ?? 1;
}