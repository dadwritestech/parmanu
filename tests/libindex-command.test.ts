import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ledger } from '../src/ledger/ledger';
import { libindexMain } from '../src/libindex/command';
import { LibIndex } from '../src/libindex/index';
import { Store } from '../src/libindex/store';

const TSV = 'package\t(packages)\tleft-pad\t\t./node_modules\npackage\t(packages)\tfs\t\tnode\n';

function setup(output = TSV, timedOut = false) {
  const dir = mkdtempSync(join(tmpdir(), 'parmanu-libcmd-'));
  const path = join(dir, 'index.sqlite');
  const out: string[] = [];
  const err: string[] = [];
  const open = async (root: string, opts: { ledger?: Ledger } = {}) =>
    new LibIndex(new Store(path), async () => ({ code: 0, output, timedOut }), ['javascript'], opts.ledger, root);
  const io = { out: (s: string) => out.push(s), err: (s: string) => err.push(s), env: {}, root: dir };
  return { path, out, err, io, open: open as typeof LibIndex.open };
}

describe('anu libindex', () => {
  test('status before a build says it is not built; build lists the names; status then counts them', async () => {
    const s = setup();
    expect(await libindexMain(['status'], s.io, s.open)).toBe(0);
    expect(s.out.join('\n')).toContain('javascript: not built');
    expect(await libindexMain(['build'], s.io, s.open)).toBe(0);
    expect(s.out.join('\n')).toContain('✓ javascript: 2 names');
    s.out.length = 0;
    expect(await libindexMain(['status'], s.io, s.open)).toBe(0);
    expect(s.out.join('\n')).toContain('javascript: 2 names');
    expect(await libindexMain(['build'], s.io, s.open)).toBe(0);
    expect(s.out.join('\n')).toContain('Already built.');
  });

  test('clear empties the index; the next status says it is not built', async () => {
    const s = setup();
    await libindexMain(['build'], s.io, s.open);
    expect(await libindexMain(['clear'], s.io, s.open)).toBe(0);
    expect(s.out.at(-1)).toBe(`Cleared ${s.path}`);
    await libindexMain(['status'], s.io, s.open);
    expect(s.out.at(-1)).toContain('javascript: not built');
  });

  test('a failed build exits 1 and says why', async () => {
    const s = setup('', true);
    expect(await libindexMain(['build'], s.io, s.open)).toBe(1);
    expect(s.err.join('\n')).toContain('✗ javascript warm: warm timed out');
  });

  test('bad subcommand, index off, and no language each exit 1', async () => {
    const s = setup();
    expect(await libindexMain(['nope'], s.io, s.open)).toBe(1);
    expect(s.err[0]).toContain('Usage: anu libindex');
    expect(await libindexMain(['status'], { ...s.io, env: { ANU_LIBINDEX: '0' } }, s.open)).toBe(1);
    expect(s.err[1]).toContain('off');
    expect(await libindexMain(['status'], s.io, async () => null)).toBe(1);
    expect(s.err[2]).toContain('No language');
  });
});
