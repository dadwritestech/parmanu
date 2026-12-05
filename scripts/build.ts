// Builds the single-file parmanu executable and, with --install, copies it onto PATH.
//   bun scripts/build.ts                     → dist/anu(.exe)
//   bun scripts/build.ts --install [--dir D] → also copies it to D (default ~/.local/bin)
import { copyFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const exeName = (platform: string = process.platform) => (platform === 'win32' ? 'anu.exe' : 'anu');

/** Whether dir is one of PATH's entries (case and trailing slashes ignored on Windows). */
export function onPath(dir: string, path: string, platform: string = process.platform): boolean {
  const norm = (p: string) => {
    const r = p.replace(/[\\/]+$/, '');
    return platform === 'win32' ? r.replace(/\//g, '\\').toLowerCase() : r;
  };
  const sep = platform === 'win32' ? ';' : ':';
  return path.split(sep).filter(Boolean).map(norm).includes(norm(dir));
}

export function parseBuildArgs(argv: string[]): { install: boolean; dir: string } {
  const i = argv.indexOf('--dir');
  return { install: argv.includes('--install'), dir: resolve(i >= 0 && argv[i + 1] ? argv[i + 1]! : join(homedir(), '.local', 'bin')) };
}

async function main(): Promise<number> {
  const { install, dir } = parseBuildArgs(process.argv.slice(2));
  const repo = resolve(import.meta.dir, '..');
  const out = join(repo, 'dist', exeName());
  const p = Bun.spawnSync(['bun', 'build', join(repo, 'src', 'cli.ts'), '--compile', '--minify', '--outfile', out], {
    cwd: repo,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (p.exitCode !== 0) return p.exitCode ?? 1;
  console.log(`Built ${out}`);
  if (!install) return 0;
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, exeName());
  try {
    copyFileSync(out, dest);
  } catch (e) {
    console.error(`Could not copy to ${dest}: ${(e as Error).message} (is parmanu running? close it and try again)`);
    return 1;
  }
  console.log(`Installed ${dest}`);
  if (!onPath(dir, process.env.PATH ?? '')) console.log(`${dir} is not on your PATH: add it, or run ${dest} directly.`);
  return 0;
}

if (import.meta.main) process.exit(await main());
