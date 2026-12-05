// The packages under packages/: what each one does, loaded the way parmanu loads them.
import { checkPackage } from '../scripts/release';
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { discoverExtensions, ExtHost } from '../src/ext/host';
import { readCatalog } from '../src/packages/marketplace';
import { installPackage } from '../src/packages/store';
import { loadResources } from '../src/resources/load';
import { loadTheme } from '../src/tui/themes';
import { packageResources } from '../src/packages/resources';
import { check, type GitInfo, secretName } from '../packages/safety/extensions/safety';

// npm pack, and the scaffolded packages' own bun test runs, take a few seconds each.
setDefaultTimeout(60_000);

const PKGS = join(import.meta.dir, '..', 'packages');
const proj = mkdtempSync(join(tmpdir(), 'parmanu-safety-'));
const onBranch = (current: string): GitInfo => ({ current: () => current, defaults: () => ['main', 'master'] });
const bash = (cmd: string, g = onBranch('feature')) => check('bash', { cmd }, proj, g);

describe('@parmanu/safety', () => {
  test('rm -r outside the project is stopped; inside it goes through', () => {
    for (const cmd of ['rm -rf /', 'rm -rf ~/code', 'rm -rf ../sibling', 'rm -r $HOME/x', 'cd x && rm -fr /etc', 'rm -rf C:\\', 'sudo rm -Rf /var/lib']) {
      expect(bash(cmd)).toContain('outside the project');
    }
    for (const cmd of ['rm -rf dist', 'rm -rf ./build node_modules', 'rm file.txt', 'rm -f ../one-file', 'ls -rf /']) expect(bash(cmd)).toBeUndefined();
  });

  test('secret files are kept out by name, through read, write, edit, grep and bash', () => {
    for (const f of ['.env', '.env.local', 'config/.env.production', 'server.pem', 'tls.key', '/home/u/.ssh/id_ed25519', 'C:\\keys\\id_rsa']) expect(secretName(f)).toBe(true);
    for (const f of ['.env.example', '.env.sample', 'id_rsa.pub', 'keyboard.ts', 'env.ts', 'monkey.txt']) expect(secretName(f)).toBe(false);
    expect(check('read', { path: '.env' }, proj)).toContain('holds secrets');
    expect(check('write', { path: 'certs/a.pem', content: 'x' }, proj)).toContain('holds secrets');
    expect(check('edit', { path: '.env.local', old: 'a', new: 'b' }, proj)).toContain('holds secrets');
    expect(bash('cat .env | head')).toContain('.env holds secrets');
    expect(check('read', { path: 'src/app.ts' }, proj)).toBeUndefined();
    expect(bash('cat .env.example')).toBeUndefined();
  });

  test('a JSON file with a key field is kept out; other JSON is fine', () => {
    mkdirSync(join(proj, 'cfg'), { recursive: true });
    writeFileSync(join(proj, 'cfg', 'router.json'), JSON.stringify({ port: 8080, router_api_key: 'sk-0123456789abcdef' }));
    writeFileSync(join(proj, 'cfg', 'plain.json'), JSON.stringify({ name: 'x', tokens: 5, password_min_length: 8 }));
    expect(check('read', { path: 'cfg/router.json' }, proj)).toContain('API keys or tokens');
    expect(bash('python -c "print(1)" cfg/router.json')).toContain('holds secrets');
    expect(check('read', { path: 'cfg/plain.json' }, proj)).toBeUndefined();
  });

  test('force pushes to the default branch are stopped; elsewhere they go through', () => {
    for (const cmd of ['git push -f origin main', 'git push --force origin master', 'git push origin +main', 'git push --force-with-lease origin HEAD:main', 'git push -fu origin refs/heads/main']) {
      expect(bash(cmd)).toContain('default branch');
    }
    expect(bash('git push --force', onBranch('main'))).toContain('force push to main');
    expect(bash('git push --force-with-lease', onBranch('main'))).toContain('main');
    expect(bash('git push origin HEAD --force', onBranch('main'))).toContain('main');
    for (const cmd of ['git push origin main', 'git push -f origin feature', 'git push --force', 'git push -u origin feature']) expect(bash(cmd)).toBeUndefined();
  });

  test('loads as a package extension, blocks through the host, and lists what it stopped', async () => {
    const res = packageResources(join(PKGS, 'safety'));
    expect(res.name).toBe('safety');
    expect(res.extensions).toEqual([join(PKGS, 'safety', 'extensions')]);
    const notes: string[] = [];
    const h = new ExtHost({ cwd: proj, note: (t) => notes.push(t), send: () => {} });
    await h.load(join(PKGS, 'safety', 'extensions', 'safety.ts'));
    expect(h.warnings).toEqual([]);
    const th = h.toolHooks()!;
    expect((await th.before('bash', { cmd: 'rm -rf /' })).block).toContain('@parmanu/safety');
    expect(await th.before('bash', { cmd: 'rm -rf dist' })).toEqual({});
    await h.commands.get('safety')!.run('');
    expect(notes).toEqual(['rm -r on /, outside the project, is blocked by @parmanu/safety']);
  });
});

describe('@parmanu/llamaforge', () => {
  const KEY = 'test-router-key-not-real';
  const dir = mkdtempSync(join(tmpdir(), 'parmanu-lf-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ router_api_key: KEY, port: 8080 }));
  const calls: string[] = [];
  const loaded = new Set(['qwen-9b']);
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const u = new URL(req.url);
      if (req.headers.get('authorization') !== `Bearer ${KEY}`) return new Response('no', { status: 401 });
      if (req.method === 'GET' && u.pathname === '/v1/models') {
        return Response.json({ data: ['qwen-27b', 'qwen-9b'].map((id) => ({ id, status: { value: loaded.has(id) ? 'loaded' : 'unloaded' } })) });
      }
      const m = u.pathname.match(/^\/models\/(load|unload)$/);
      if (req.method === 'POST' && m) {
        const { model } = (await req.json()) as { model: string };
        calls.push(`${m[1]} ${model}`);
        m[1] === 'load' ? loaded.add(model) : loaded.delete(model);
        return Response.json({ ok: true });
      }
      return new Response('not found', { status: 404 });
    },
  });
  const env = { LLAMAFORGE_URL: `http://127.0.0.1:${server.port}/v1`, LLAMAFORGE_CONFIG: join(dir, 'config.json') };

  async function commands(e: Record<string, string>) {
    const mod = await import('../packages/llamaforge/extensions/llamaforge');
    const notes: string[] = [];
    const cmds = new Map<string, (arg: string) => Promise<void> | void>();
    mod.default({ registerCommand: (n, c) => cmds.set(n, c.run), notify: (t) => notes.push(t) }, { env: e });
    return { notes, run: async (name: string, arg = '') => cmds.get(name)!(arg) };
  }

  test('/models, /load and /unload talk to the router with the key from config.json, and never show it', async () => {
    const { notes, run } = await commands(env);
    await run('models');
    await run('load', 'qwen-27b');
    await run('unload', ' qwen-9b ');
    await run('models');
    await run('load');
    expect(calls).toEqual(['load qwen-27b', 'unload qwen-9b']);
    expect(notes).toEqual(['● qwen-9b\n  qwen-27b', 'loading qwen-27b', 'unloaded qwen-9b', '● qwen-27b\n  qwen-9b', 'usage: /load <model id> (see /models)']);
    expect(notes.join('\n')).not.toContain(KEY);
  });

  test('without the key the router refuses, and the note says how to give it (still without any key)', async () => {
    const { notes, run } = await commands({ LLAMAFORGE_URL: env.LLAMAFORGE_URL, LLAMAFORGE_CONFIG: join(dir, 'missing.json') });
    await run('models');
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('HTTP 401 (set LLAMAFORGE_API_KEY or LLAMAFORGE_CONFIG)');
    expect(notes[0]).not.toContain(KEY);
    server.stop(true);
  });
});

const npm = Bun.which('npm');
const node = Bun.which('node');

async function sh(cmd: string[], cwd: string) {
  const p = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
}

describe.skipIf(!npm)('the packed packages install and load', () => {
  test('safety, playbooks and llamaforge: npm pack, install the tarball contents, and parmanu finds what each brings', async () => {
    const env = { ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-home-')) };
    const root = mkdtempSync(join(tmpdir(), 'parmanu-root-'));
    for (const name of ['safety', 'playbooks', 'llamaforge']) {
      const dest = mkdtempSync(join(tmpdir(), `parmanu-pack-${name}-`));
      const packed = await sh([npm!, 'pack', '--silent', '--pack-destination', dest], join(PKGS, name));
      expect(packed.code).toBe(0);
      const tgz = readdirSync(dest).find((f) => f.endsWith('.tgz'))!;
      expect(tgz).toBe(`parmanu-${name}-0.1.0.tgz`);
      expect((await sh(['tar', '-xzf', tgz], dest)).code).toBe(0);
      installPackage(join(dest, 'package'), { env, root });
    }
    const r = loadResources({ env, root, includeGlobal: true, home: mkdtempSync(join(tmpdir(), 'parmanu-h-')) });
    expect(r.packages?.map((p) => p.name).sort()).toEqual(['llamaforge', 'playbooks', 'safety']);
    expect(r.skills.map((s) => s.name).sort()).toEqual(['cpp', 'go', 'java', 'javascript', 'python', 'rust']);
    expect(r.skills.every((s) => s.description.length > 20)).toBe(true);
    const exts = discoverExtensions({ root, parmanuHome: env.ANU_HOME, trusted: false, includeGlobal: true, packages: r.packages!.flatMap((p) => p.extensions) });
    expect(exts.map((p) => basename(p)).sort()).toEqual(['llamaforge.ts', 'safety.ts']);
    const h = new ExtHost({ cwd: root, note: () => {}, send: () => {} });
    for (const e of exts) await h.load(e);
    expect(h.warnings).toEqual([]);
    expect([...h.commands.keys()].sort()).toEqual(['load', 'models', 'safety', 'unload']);
    expect((await h.toolHooks()!.before('read', { path: '.env' })).block).toContain('holds secrets');
  });
});

describe('the parmanu marketplace', () => {
  // Relative paths, not npm sources: parmanu 0.4.14 and Claude Code read them, and the clone already has the packages.
  test('lists every package under packages/ that parmanu installs, by its folder in the repo', () => {
    const cat = readCatalog(join(import.meta.dir, '..'));
    expect(cat.name).toBe('parmanu');
    const want = ['llamaforge', 'playbooks', 'safety'].map((n) => ({ name: n, source: join(PKGS, n), description: expect.any(String) }));
    expect(cat.plugins.sort((a, b) => a.name.localeCompare(b.name))).toEqual(want);
  });
});

describe.skipIf(!node)('create-parmanu-package', () => {
  const CLI = join(PKGS, 'create-parmanu-package', 'bin', 'create.mjs');
  for (const kind of ['skill', 'extension', 'theme', 'hook']) {
    test(`--kind ${kind} writes a package whose own test passes, and parmanu reads it`, async () => {
      const base = mkdtempSync(join(tmpdir(), 'parmanu-create-'));
      const made = await sh([node!, CLI, 'my-kit', '--kind', kind, '--name', '@me/my-kit'], base);
      expect(made.err).toBe('');
      expect(made.code).toBe(0);
      const dir = join(base, 'my-kit');
      expect(readFileSync(join(dir, 'README.md'), 'utf8')).toContain('anu install npm:@me/my-kit');
      const own = await sh([process.execPath, 'test'], dir);
      expect(own.code).toBe(0);
      expect(own.err).toMatch(/1 pass\s+0 fail/);
      const res = packageResources(dir);
      expect(res.name).toBe('my-kit');
      if (kind === 'skill') expect(res.skills).toEqual([join(dir, 'skills')]);
      if (kind === 'extension') expect(res.extensions).toEqual([join(dir, 'extensions')]);
      if (kind === 'hook') expect(res.hooks.map((x) => x.path)).toEqual([join(dir, 'hooks', 'hooks.json')]);
      if (kind === 'theme') {
        const t = loadTheme({ ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-th-')), ANU_THEME: 'my-kit' }, res.themes);
        expect(t.warnings).toEqual([]);
        expect(t.palette.cite).toBe('#d9a441');
      }
    });
  }

  test('refuses a folder that is not empty, and an unknown kind', async () => {
    const base = mkdtempSync(join(tmpdir(), 'parmanu-create-'));
    writeFileSync(join(base, 'x'), '');
    expect((await sh([node!, CLI, '.', '--kind', 'skill'], base)).err).toContain('is not empty');
    const bad = await sh([node!, CLI, 'k', '--kind', 'widget'], base);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('Usage');
  });
});

describe('bun run release --package', () => {
  const repo = join(import.meta.dir, '..');
  test('every official package passes the checks (no dry run here: that asks the registry)', () => {
    for (const name of ['safety', 'playbooks', 'llamaforge', 'create-parmanu-package']) {
      const r = checkPackage(repo, name, { dryRun: false, tag: null });
      expect(r.problems).toEqual([]);
      expect(r.npmName).toBe(name === 'create-parmanu-package' ? name : `@parmanu/${name}`);
    }
  });
  test('an unknown or path-like name is refused with the list of packages', () => {
    for (const name of ['nope', '../src']) {
      const r = checkPackage(repo, name, { dryRun: false, tag: null });
      expect(r.problems[0]).toContain('safety');
    }
  });
});
