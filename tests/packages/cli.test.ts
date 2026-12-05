import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CliIO, main } from '../../src/cli';

const tmp = () => mkdtempSync(join(tmpdir(), 'parmanu-pcli-'));
const put = (p: string, text: string) => {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
};

function io(cwd: string, env: Record<string, string>) {
  const outs: string[] = [];
  const errs: string[] = [];
  const o = { outs, errs, out: (s: string) => outs.push(s), err: (s: string) => errs.push(s), env, cwd, isTTY: false } as unknown as CliIO & {
    outs: string[];
    errs: string[];
  };
  return o;
}

describe('anu install, list, update, remove, marketplace', () => {
  test('a plugin from a marketplace, end to end', async () => {
    const env = { ANU_HOME: tmp() };
    const cwd = tmp();
    const m = tmp();
    put(join(m, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'acme', plugins: [{ name: 'fmt', source: './fmt', description: 'Formats' }] }));
    put(join(m, 'fmt', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'fmt' }));
    put(join(m, 'fmt', 'commands', 'fmt.md'), 'Format $1');
    put(join(m, 'fmt', 'agents', 'a.md'), 'agent');

    let x = io(cwd, env);
    expect(await main(['marketplace', 'add', m], x)).toBe(0);
    expect(x.outs[0]).toContain('Added marketplace acme: 1 plugin(s)');

    x = io(cwd, env);
    expect(await main(['marketplace', 'list'], x)).toBe(0);
    expect(x.outs[0]).toContain('fmt@acme  Formats');

    x = io(cwd, env);
    expect(await main(['install', 'fmt@acme'], x)).toBe(0);
    expect(x.outs[0]).toBe('Installed fmt (Claude Code plugin, path): prompts 1, agents 1');
    expect(x.outs[1]).toContain('subagents');

    x = io(cwd, env);
    expect(await main(['list'], x)).toBe(0);
    expect(x.outs[0]).toContain('global:\n  fmt  prompts 1, agents 1');

    x = io(cwd, env);
    expect(await main(['update'], x)).toBe(0);
    expect(x.outs[0]).toContain('nothing to update');

    x = io(cwd, env);
    expect(await main(['remove', 'fmt'], x)).toBe(0);
    expect(x.outs[0]).toContain('Removed fmt');

    x = io(cwd, env);
    expect(await main(['marketplace', 'remove', 'acme'], x)).toBe(0);
    x = io(cwd, env);
    expect(await main(['list'], x)).toBe(0);
    expect(x.outs[0]).toContain('No packages installed');
  });

  test('-l in an untrusted project says to trust it', async () => {
    const env = { ANU_HOME: tmp() };
    const cwd = tmp();
    const pkg = tmp();
    put(join(pkg, 'prompts', 'p.md'), 'p');
    const x = io(cwd, env);
    expect(await main(['install', pkg, '-l'], x)).toBe(0);
    expect(x.outs.at(-1)).toContain('anu trust');
    const l = io(cwd, env);
    await main(['list'], l);
    expect(l.outs[0]).toContain('this project:');
  });

  test('errors and usage', async () => {
    const env = { ANU_HOME: tmp() };
    let x = io(tmp(), env);
    expect(await main(['install'], x)).toBe(1);
    expect(x.errs[0]).toContain('Usage:');
    x = io(tmp(), env);
    expect(await main(['remove', 'nope'], x)).toBe(1);
    expect(x.errs[0]).toBe('anu remove: no package named nope');
    x = io(tmp(), env);
    expect(await main(['marketplace', 'frob'], x)).toBe(1);
  });
});
