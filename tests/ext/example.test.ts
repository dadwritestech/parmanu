import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExtHost } from '../../src/ext/host';

describe('the example extension', () => {
  test('block-rm-rf blocks rm -rf outside the project and lists it in /rmlog', async () => {
    const notes: string[] = [];
    const h = new ExtHost({ cwd: tmpdir(), note: (t) => notes.push(t), send: () => {} });
    await h.load(join(import.meta.dir, '..', '..', 'examples', 'extensions', 'block-rm-rf.ts'));
    expect(h.warnings).toEqual([]);
    const th = h.toolHooks()!;
    expect((await th.before('bash', { cmd: 'rm -rf /' })).block).toContain('blocked by block-rm-rf.ts');
    expect(await th.before('bash', { cmd: 'rm -rf dist' })).toEqual({});
    expect(await th.before('read', { path: '/' })).toEqual({});
    await h.commands.get('rmlog')!.run('');
    expect(notes).toEqual(['rm -rf /']);
  });
});
