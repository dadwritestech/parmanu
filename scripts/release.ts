// Builds parmanu's npm packages into dist/npm and stops at a dry run: the user runs npm publish.
//   bun run release [--tag next] [--skip <target>]...
//   bun run release --package <name>   checks packages/<name> (an official @parmanu package) the same way
//   test-only: --only <target> --no-checks --no-dry-run --out <dir>
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { isMusl } from '../bin/launch.js';
import { binName, HOMEPAGE, launcherTable, mainPackageJson, platformPackageJson, type Target, TARGETS, targetFor } from './targets';

export interface ReleaseArgs {
  tag: string | null;
  skip: string[];
  only: string | null;
  checks: boolean;
  dryRun: boolean;
  out: string;
  /** --package <name>: check packages/<name> instead of building parmanu. */
  pkg: string | null;
}

export function parseReleaseArgs(argv: string[], repo: string): ReleaseArgs {
  const val = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? (argv[i + 1] ?? null) : null;
  };
  const skip = argv.flatMap((a, i) => (a === '--skip' && argv[i + 1] ? [argv[i + 1]!] : []));
  return {
    tag: val('--tag'),
    skip,
    only: val('--only'),
    checks: !argv.includes('--no-checks'),
    dryRun: !argv.includes('--no-dry-run'),
    out: resolve(val('--out') ?? join(repo, 'dist', 'npm')),
    pkg: val('--package'),
  };
}

export function selectTargets(a: Pick<ReleaseArgs, 'skip' | 'only'>): Target[] {
  const known = TARGETS.map((t) => t.key);
  for (const k of [...a.skip, ...(a.only ? [a.only] : [])])
    if (!known.includes(k)) throw new Error(`unknown target ${k}; known: ${known.join(', ')}`);
  return TARGETS.filter((t) => (a.only ? t.key === a.only : !a.skip.includes(t.key)));
}

export function versionProblem(pkgVersion: string, versionTs: string): string | null {
  const m = versionTs.match(/VERSION = '([^']+)'/);
  if (!m) return 'src/version.ts has no VERSION';
  return m[1] === pkgVersion ? null : `package.json is ${pkgVersion} but src/version.ts is ${m[1]}`;
}

/** The launcher source with its target table regenerated from scripts/targets.ts. */
export function withTable(launcher: string): string {
  return launcher.replace(/^const TARGETS = .*;$/m, launcherTable());
}

const SECRET = /(^|\/)(\.env[^/]*|id_(rsa|ed25519|ecdsa|dsa)|[^/]+\.(pem|key))$/;

/** Files under dir, relative and with forward slashes, whose names look like secrets. */
export function secretFiles(dir: string): string[] {
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).replace(/\\/g, '/'))
    .filter((p) => SECRET.test(p));
}

export function publishCommands(platformDirs: string[], mainDir: string, tag: string | null): string[] {
  const t = tag ? ` --tag ${tag}` : '';
  return [...platformDirs, mainDir].map((d) => `cd "${d}" && npm publish --access public${t}`);
}
const NPM = Bun.which('npm') ?? 'npm';

function sh(cmd: string[], cwd: string): { code: number; out: string; err: string } {
  const p = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() };
}

const lastLines = (s: string) => s.trim().split('\n').slice(-3).join(' | ');

/** Problems that stop a release before anything is built. */
export function preflight(repo: string): string[] {
  const problems: string[] = [];
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const vp = versionProblem(pkg.version, readFileSync(join(repo, 'src', 'version.ts'), 'utf8'));
  if (vp) problems.push(vp);
  if (sh(['git', 'status', '--porcelain'], repo).out.trim()) problems.push('the git tree has uncommitted changes');
  if (sh([process.execPath, 'test'], repo).code !== 0) problems.push('bun test failed');
  if (sh([process.execPath, 'run', 'typecheck'], repo).code !== 0) problems.push('the typecheck failed');
  return problems;
}

/** The npm package holding bun's runtime for a --target: npm says aarch64 where bun's targets say arm64. */
export function runtimePackage(bunTarget: string): { name: string; exe: string } {
  const plat = bunTarget.replace(/^bun-/, '').replace(/-arm64(?=-|$)/, '-aarch64');
  return { name: `@oven/bun-${plat}`, exe: plat.startsWith('windows') ? 'bun.exe' : 'bun' };
}

/** Bun's runtime for a target, fetched from npm, checked against npm's sha512 integrity, and cached in the temp dir. */
function fetchRuntime(bunTarget: string, version: string, repo: string): string {
  const { name, exe } = runtimePackage(bunTarget);
  const dir = join(tmpdir(), 'parmanu-bun-runtimes', `${name.replace('/', '+')}-${version}`);
  const bin = join(dir, 'package', 'bin', exe);
  if (existsSync(bin)) return bin;
  const meta = sh(['curl', '-fsSL', `https://registry.npmjs.org/${name.replace('/', '%2f')}/${version}`], repo);
  if (meta.code !== 0) throw new Error(`could not read ${name}@${version} from npm: ${lastLines(meta.err)}`);
  const dist = (JSON.parse(meta.out) as { dist: { tarball: string; integrity: string } }).dist;
  mkdirSync(dir, { recursive: true });
  const tgz = join(dir, 'runtime.tgz');
  const dl = sh(['curl', '-fsSL', '-o', tgz, dist.tarball], repo);
  if (dl.code !== 0) throw new Error(`could not download ${dist.tarball}: ${lastLines(dl.err)}`);
  const got = `sha512-${createHash('sha512').update(readFileSync(tgz)).digest('base64')}`;
  if (got !== dist.integrity) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`${name}@${version}: the download does not match npm's integrity`);
  }
  const x = sh(['tar', '-xzf', 'runtime.tgz', `package/bin/${exe}`], dir); // relative: GNU tar reads C: as a host
  if (x.code !== 0 || !existsSync(bin)) throw new Error(`could not unpack ${tgz}: ${lastLines(x.err)}`);
  return bin;
}

export function stagePlatform(repo: string, out: string, t: Target, version: string): string {
  const dir = join(out, `cli-${t.key}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'bin'), { recursive: true });
  const build = (extra: string[]) =>
    sh([process.execPath, 'build', join(repo, 'src', 'cli.ts'), '--compile', '--minify', `--target=${t.bun}`, ...extra, '--outfile', join(dir, 'bin', binName(t))], repo);
  let b = build([]);
  // Bun 1.3.11 on Windows downloads bun-windows-aarch64 but fails to extract it; fetch and verify it ourselves.
  if (b.code !== 0 && /Failed to extract executable/.test(b.err + b.out)) b = build(['--compile-executable-path', fetchRuntime(t.bun, Bun.version, repo)]);
  if (b.code !== 0) throw new Error(`could not build ${t.key} (${t.bun}): ${lastLines(b.err || b.out)}. Drop it with --skip ${t.key}`);
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(platformPackageJson(t, version), null, 2)}\n`);
  writeFileSync(join(dir, 'README.md'), `# ${t.pkg}\n\nThe prebuilt \`anu\` binary of [parmanu](${HOMEPAGE}) for ${t.key}. Install \`parmanu\`, not this package.\n`);
  cpSync(join(repo, 'LICENSE'), join(dir, 'LICENSE'));
  return dir;
}

export function stageMain(repo: string, out: string, version: string, targets: Target[]): string {
  const dir = join(out, 'parmanu');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'bin'), { recursive: true });
  cpSync(join(repo, 'bin', 'anu.js'), join(dir, 'bin', 'anu.js'));
  cpSync(join(repo, 'bin', 'launch.d.ts'), join(dir, 'bin', 'launch.d.ts'));
  writeFileSync(join(dir, 'bin', 'launch.js'), withTable(readFileSync(join(repo, 'bin', 'launch.js'), 'utf8')));
  cpSync(join(repo, 'src'), join(dir, 'src'), { recursive: true });
  // src/docs/embedded.ts imports the user docs from ../../docs, so they ship beside src/.
  mkdirSync(join(dir, 'docs'), { recursive: true });
  for (const f of readdirSync(join(repo, 'docs'))) if (f.endsWith('.md')) cpSync(join(repo, 'docs', f), join(dir, 'docs', f));
  cpSync(join(repo, 'LICENSE'), join(dir, 'LICENSE'));
  writeFileSync(join(dir, 'README.md'), npmReadme(readFileSync(join(repo, 'README.md'), 'utf8'), HOMEPAGE));
  const base = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(mainPackageJson(base, version, targets), null, 2)}\n`);
  const sdk = buildNodeSdk(repo, dir);
  if (sdk.length) throw new Error(sdk.join('; '));
  return dir;
}

/**
 * The SDK for Node: src/sdk-node.ts bundled into <dir>/dist/sdk.js, and its declarations into dist/types with
 * dist/sdk.d.ts pointing at them. Returns problems (empty when it built).
 */
export function buildNodeSdk(repo: string, dir: string): string[] {
  const dist = join(dir, 'dist');
  rmSync(dist, { recursive: true, force: true });
  const entry = join(repo, 'src', 'sdk-node.ts');
  const js = sh([process.execPath, 'build', entry, '--target=node', '--format=esm', '--outfile', join(dist, 'sdk.js')], repo);
  if (js.code !== 0) return [`bun build of the Node SDK failed: ${lastLines(js.err)}`];
  const tsc = join(repo, 'node_modules', 'typescript', 'bin', 'tsc');
  const dts = sh([process.execPath, tsc, entry, '--ignoreConfig', '--declaration', '--emitDeclarationOnly', '--outDir', join(dist, 'types'),
    '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler', '--strict', '--skipLibCheck', '--types', 'node'], repo);
  if (dts.code !== 0) return [`the Node SDK's declarations failed: ${lastLines(dts.out + dts.err)}`];
  writeFileSync(join(dist, 'sdk.d.ts'), "export * from './types/sdk-node.js';\n");
  return [];
}

/**
 * The README npm shows: its Install section is for people installing from npm, not building from source, and its
 * relative links (which npm would resolve against npmjs.com, with no repository to point at) go to the site's pages.
 * docs/<name>.md becomes <homepage>/docs/<name>/ as site/build.ts publishes it; other relative links keep their text.
 */
export function npmReadme(readme: string, homepage: string): string {
  const install = [
    '## Install', '', '```', 'npm i -g parmanu', '```', '',
    'npm picks the prebuilt `anu` binary for your platform: Windows, macOS or Linux (glibc or musl), x64 or arm64.',
    'The `anu` and `parmanu` commands both start it.', '', '',
  ].join('\n');
  const withInstall = readme.replace(/^## Install\r?\n[\s\S]*?(?=^## )/m, install);
  return withInstall.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, text: string, href: string) => {
    if (/^(?:[a-z]+:|#)/i.test(href)) return all;
    const doc = href.match(/^(?:\.\/)?docs\/([\w-]+)\.md(#.*)?$/);
    if (doc) return `[${text}](${homepage}/docs/${doc[1]}/${doc[2] ?? ''})`;
    return /^`.*`$/.test(text) ? text : `\`${text}\``;
  });
}

/** The paths npm would put in the tarball, from `npm pack --dry-run --json`. */
export function packedFiles(dir: string): string[] {
  const p = sh([NPM, 'pack', '--dry-run', '--json'], dir);
  if (p.code !== 0) throw new Error(`npm pack --dry-run failed in ${dir}: ${lastLines(p.err)}`);
  return (JSON.parse(p.out) as { files: { path: string }[] }[])[0]!.files.map((f) => f.path.replace(/\\/g, '/'));
}

/** Lays the staged packages out as npm would install them, and runs anu --version through node and bun. */
export function smoke(out: string, mainDir: string, platformDir: string, host: Target, version: string): string[] {
  const nm = join(out, 'smoke', 'node_modules');
  rmSync(join(out, 'smoke'), { recursive: true, force: true });
  cpSync(mainDir, join(nm, 'parmanu'), { recursive: true });
  cpSync(platformDir, join(nm, host.pkg), { recursive: true });
  const launcher = join(nm, 'parmanu', 'bin', 'anu.js');
  const problems: string[] = [];
  const node = Bun.which('node');
  const runners: [string, string | null][] = [['node', node], ['bun', process.execPath]];
  for (const [name, exe] of runners) {
    if (!exe) {
      problems.push(`smoke test: ${name} is not on PATH`);
      continue;
    }
    const r = sh([exe, launcher, '--version'], out);
    if (r.code !== 0 || r.out.trim() !== version) problems.push(`smoke test under ${name}: exit ${r.code}, printed "${r.out.trim()}" ${lastLines(r.err)}`);
  }
  if (node) {
    // The SDK by its package name, the way a Node program imports it.
    const probe = "const m = await import('parmanu/sdk'); console.log(typeof m.RpcClient, typeof m.createSession);";
    const r = sh([node, '--input-type=module', '-e', probe], join(out, 'smoke'));
    if (r.code !== 0 || r.out.trim() !== 'function function') problems.push(`smoke test: node could not import parmanu/sdk: ${lastLines(r.err)}`);
  }
  rmSync(join(out, 'smoke'), { recursive: true, force: true });
  return problems;
}

export function dryRun(dir: string, tag: string | null): string[] {
  const p = sh([NPM, 'publish', '--dry-run', '--access', 'public', ...(tag ? ['--tag', tag] : [])], dir);
  return p.code === 0 ? [] : [`npm publish --dry-run failed in ${dir}: ${lastLines(p.err)}`];
}

/** Checks one of the official packages in packages/<name>: its manifest, what npm would pack, no secrets, and a dry run. */
export function checkPackage(repo: string, name: string, opts: { dryRun: boolean; tag: string | null }): { dir: string; npmName: string; problems: string[] } {
  const dir = join(repo, 'packages', name);
  const manifest = join(dir, 'package.json');
  if (!/^[\w-]+$/.test(name) || !existsSync(manifest)) {
    const known = existsSync(join(repo, 'packages')) ? readdirSync(join(repo, 'packages')).join(', ') : 'none';
    return { dir, npmName: '', problems: [`no package "${name}" in packages/ (there are: ${known})`] };
  }
  const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string; version?: string; files?: string[] };
  const problems: string[] = [];
  if (!pkg.name || !pkg.version) problems.push(`${manifest} needs a name and a version`);
  if (!pkg.files?.length) problems.push(`${manifest} has no "files" list, so npm would pack everything`);
  problems.push(...secretFiles(dir).map((f) => `refusing a secret-looking file: ${join(dir, f)}`));
  if (!problems.length) {
    const packed = packedFiles(dir);
    for (const f of ['package.json', 'README.md']) if (!packed.includes(f)) problems.push(`${dir}: npm would not pack ${f}`);
    if (opts.dryRun) problems.push(...dryRun(dir, opts.tag));
  }
  return { dir, npmName: pkg.name ?? '', problems };
}

async function main(): Promise<number> {
  const repo = resolve(import.meta.dir, '..');
  const a = parseReleaseArgs(process.argv.slice(2), repo);
  if (a.pkg) {
    const r = checkPackage(repo, a.pkg, a);
    for (const x of r.problems) console.error(`release: ${x}`);
    if (r.problems.length) return 1;
    console.log(`
${r.npmName} checked. To publish, log in to npm, then run:`);
    console.log(`  cd ${relative(process.cwd(), r.dir) || '.'} && npm publish --access public${a.tag ? ` --tag ${a.tag}` : ''}`);
    return 0;
  }
  const version: string = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;
  if (a.checks) {
    const p = preflight(repo);
    if (p.length) {
      for (const x of p) console.error(`release: ${x}`);
      return 1;
    }
  }
  const targets = selectTargets(a);
  mkdirSync(a.out, { recursive: true });
  const platformDirs: string[] = [];
  for (const t of targets) {
    console.log(`building ${t.pkg}`);
    platformDirs.push(stagePlatform(repo, a.out, t, version));
  }
  const mainDir = stageMain(repo, a.out, version, targets);
  const leaks = [mainDir, ...platformDirs].flatMap((d) => secretFiles(d).map((f) => join(d, f)));
  if (leaks.length) {
    for (const f of leaks) console.error(`release: refusing to stage a secret-looking file: ${f}`);
    return 1;
  }
  const problems: string[] = [];
  const mustPack: [string, string[]][] = [
    [mainDir, ['bin/anu.js', 'bin/launch.js', 'src/cli.ts', 'dist/sdk.js', 'dist/sdk.d.ts', 'docs/agents.md', 'README.md', 'LICENSE', 'package.json']],
    ...targets.map((t, i): [string, string[]] => [platformDirs[i]!, [`bin/${binName(t)}`, 'package.json', 'LICENSE']]),
  ];
  for (const [dir, files] of mustPack) {
    const packed = packedFiles(dir);
    for (const f of files) if (!packed.includes(f)) problems.push(`${dir}: npm would not pack ${f}`);
  }
  const host = targetFor(process.platform, process.arch, isMusl());
  const hostIndex = host ? targets.indexOf(host) : -1;
  if (host && hostIndex >= 0) {
    const s = smoke(a.out, mainDir, platformDirs[hostIndex]!, host, version);
    problems.push(...s);
    if (!s.length) console.log(`smoke test passed: anu ${version} runs under node and bun`);
  } else console.log("smoke test skipped: this machine's target is not in this release");
  if (a.dryRun) for (const d of [...platformDirs, mainDir]) problems.push(...dryRun(d, a.tag));
  if (problems.length) {
    for (const x of problems) console.error(`release: ${x}`);
    return 1;
  }
  console.log(`\nparmanu ${version}: ${targets.length + 1} packages staged in ${a.out} and checked.`);
  console.log('To publish, log in to npm (the @parmanu org must exist), then run:');
  for (const line of publishCommands(platformDirs, mainDir, a.tag)) console.log(`  ${line}`);
  return 0;
}

if (import.meta.main) process.exit(await main());
