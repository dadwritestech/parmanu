import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installPackage, loadPackages, parseSource, readManifest, removePackage, type Runner, run, updatePackages } from '../../src/packages/store';

const tmp = () => mkdtempSync(join(tmpdir(), 'parmanu-store-'));
const put = (p: string, text: string) => {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
};

/** A git repo holding a Claude Code plugin named "gitkit". */
function gitPlugin(): string {
  const d = tmp();
  put(join(d, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'gitkit' }));
  put(join(d, 'commands', 'hi.md'), 'Say hi');
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one']]) run('git', args, d);
  return d;
}

describe('parseSource', () => {
  test('npm, github, git URLs and paths', () => {
    const d = tmp();
    expect(parseSource('npm:@me/tools@1.2', d)).toEqual({ kind: 'npm', target: '@me/tools@1.2', name: '@me/tools' });
    expect(parseSource('npm:kit', d).name).toBe('kit');
    expect(parseSource('github:me/kit', d)).toEqual({ kind: 'git', target: 'https://github.com/me/kit.git', name: 'kit' });
    expect(parseSource('https://gitlab.com/me/kit.git', d)).toMatchObject({ kind: 'git', name: 'kit' });
    expect(parseSource('git@github.com:me/kit.git', d)).toMatchObject({ kind: 'git', name: 'kit' });
    expect(parseSource('.', d)).toMatchObject({ kind: 'path', target: d });
    expect(() => parseSource('nope', d)).toThrow('no such directory');
  });
});

describe('install, list, update, remove', () => {
  test('a local path is linked, not copied', () => {
    const env = { ANU_HOME: tmp() };
    const pkg = tmp();
    put(join(pkg, 'prompts', 'a.md'), 'a');
    const { entry } = installPackage(pkg, { env, root: tmp() });
    expect(entry).toMatchObject({ kind: 'path', dir: pkg });
    expect(readManifest(env.ANU_HOME).packages).toHaveLength(1);
    expect(() => installPackage(pkg, { env, root: tmp() })).toThrow('already installed');
    expect(updatePackages(undefined, { env, root: tmp() })[0]).toContain('nothing to update');
    removePackage(entry.name, { env, root: tmp() });
    expect(existsSync(pkg)).toBe(true);
    expect(readManifest(env.ANU_HOME).packages).toEqual([]);
  });

  test('a git source is cloned into the store, updated, and deleted on remove', () => {
    const env = { ANU_HOME: tmp() };
    const repo = gitPlugin();
    const { entry, res } = installPackage(`git:${repo}`, { env, root: tmp() });
    expect(entry.name).toBe('gitkit');
    expect(entry.dir).toBe(join(env.ANU_HOME, 'packages', entry.dir.split(/[\\/]/).pop()!));
    expect(res.prompts).toHaveLength(1);
    expect(updatePackages('gitkit', { env, root: tmp() })).toEqual(['gitkit: updated']);
    removePackage('gitkit', { env, root: tmp() });
    expect(existsSync(entry.dir)).toBe(false);
  });

  test('-l keeps the package in the project; it loads only when trusted', () => {
    const env = { ANU_HOME: tmp() };
    const root = tmp();
    const pkg = tmp();
    put(join(pkg, 'skills', 's', 'SKILL.md'), 'x');
    installPackage(pkg, { env, root, local: true });
    expect(readManifest(join(root, '.anu')).packages).toHaveLength(1);
    expect(loadPackages({ env, root, trusted: false, includeGlobal: true }).packages).toEqual([]);
    expect(loadPackages({ env, root, trusted: true, includeGlobal: false }).packages[0]!.skills).toEqual([join(pkg, 'skills')]);
  });

  test('npm goes through npm install with a shared prefix', () => {
    const env = { ANU_HOME: tmp() };
    const calls: string[][] = [];
    const fake: Runner = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args[0] === 'install') put(join(args[2]!, 'node_modules', '@me', 'kit', 'prompts', 'p.md'), 'p');
      return { code: 0, out: '' };
    };
    const { entry } = installPackage('npm:@me/kit', { env, root: tmp(), run: fake });
    expect(entry.dir).toBe(join(env.ANU_HOME, 'packages', '_npm', 'node_modules', '@me/kit'));
    expect(calls[0]!.slice(0, 2)).toEqual(['npm', 'install']);
    removePackage(entry.name, { env, root: tmp(), run: fake });
    expect(calls[1]!.slice(0, 2)).toEqual(['npm', 'uninstall']);
  });

  test('a package whose directory went away is a warning', () => {
    const env = { ANU_HOME: tmp() };
    const pkg = tmp();
    put(join(pkg, 'prompts', 'a.md'), 'a');
    installPackage(pkg, { env, root: tmp() });
    put(join(env.ANU_HOME, 'packages.json'), JSON.stringify({ packages: [{ name: 'x', source: 'y', kind: 'path', dir: join(pkg, 'gone') }] }));
    expect(loadPackages({ env, root: tmp(), trusted: false, includeGlobal: true }).warnings[0]).toContain('missing');
  });
});
