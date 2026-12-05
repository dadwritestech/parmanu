import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addMarketplace, install, listMarketplaces, readCatalog, removeMarketplace, updateMarketplaces } from '../../src/packages/marketplace';
import { readManifest, run } from '../../src/packages/store';

const tmp = () => mkdtempSync(join(tmpdir(), 'parmanu-market-'));
const put = (p: string, text: string) => {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
};

/** A marketplace "acme" with one local plugin "fmt" and one on GitHub. */
function market(): string {
  const d = tmp();
  put(
    join(d, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({
      name: 'acme',
      plugins: [
        { name: 'fmt', source: './plugins/fmt', description: 'Formats code' },
        { name: 'remote', source: { source: 'github', repo: 'acme/remote' } },
        { name: 'onnpm', source: { source: 'npm', package: '@acme/kit', version: '^1.2' }, description: 'From npm' },
        { name: 'broken' },
      ],
    }),
  );
  put(join(d, 'plugins', 'fmt', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'fmt' }));
  put(join(d, 'plugins', 'fmt', 'commands', 'fmt.md'), 'Format $1');
  return d;
}

describe('marketplaces', () => {
  test('readCatalog resolves plugin sources', () => {
    const d = market();
    const cat = readCatalog(d);
    expect(cat.name).toBe('acme');
    expect(cat.plugins).toEqual([
      { name: 'fmt', source: join(d, 'plugins', 'fmt'), description: 'Formats code' },
      { name: 'remote', source: 'git:https://github.com/acme/remote.git', description: '' },
      { name: 'onnpm', source: 'npm:@acme/kit@^1.2', description: 'From npm' },
    ]);
    expect(() => readCatalog(tmp())).toThrow('marketplace.json');
  });

  test('add, list, install plugin@marketplace, remove', () => {
    const env = { ANU_HOME: tmp() };
    const c = { env, root: tmp() };
    const d = market();
    expect(addMarketplace(d, c).entry).toMatchObject({ name: 'acme', kind: 'path', dir: d });
    expect(() => addMarketplace(d, c)).toThrow('already added');
    expect(listMarketplaces(c)).toEqual([`acme  (${d})`, '  fmt@acme  Formats code', '  remote@acme', '  onnpm@acme  From npm']);
    const { entry, res } = install('fmt@acme', c);
    expect(entry).toMatchObject({ name: 'fmt', kind: 'path', dir: join(d, 'plugins', 'fmt') });
    expect(res.prompts).toHaveLength(1);
    expect(() => install('nope@acme', c)).toThrow('no plugin named nope');
    expect(() => install('fmt@other', c)).toThrow('no marketplace named other');
    expect(updateMarketplaces(undefined, c)[0]).toContain('read in place');
    removeMarketplace('acme', c);
    expect(readManifest(env.ANU_HOME).marketplaces).toEqual([]);
    expect(existsSync(d)).toBe(true);
  });

  test('a git marketplace is cloned, pulled and deleted on remove', () => {
    const env = { ANU_HOME: tmp() };
    const c = { env, root: tmp() };
    const d = market();
    for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one']]) run('git', args, d);
    const { entry } = addMarketplace(`git:${d}`, c);
    expect(entry.dir.startsWith(join(env.ANU_HOME, 'marketplaces'))).toBe(true);
    expect(updateMarketplaces('acme', c)).toEqual(['acme: updated']);
    removeMarketplace('acme', c);
    expect(existsSync(entry.dir)).toBe(false);
  });
});
