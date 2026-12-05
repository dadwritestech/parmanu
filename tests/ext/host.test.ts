import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverExtensions, ExtHost } from '../../src/ext/host';
import type { ToolContext } from '../../src/tools/types';

let n = 0;

function extFile(code: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'parmanu-ext-'));
  const file = join(dir, `ext${++n}.ts`);
  writeFileSync(file, code);
  return file;
}

function host() {
  const notes: string[] = [];
  const sent: string[] = [];
  const h = new ExtHost({ cwd: tmpdir(), note: (t, tone) => notes.push(`${tone ?? 'dim'}:${t}`), send: (t) => sent.push(t), reserved: ['help'] });
  return { h, notes, sent };
}

const ctx = {} as ToolContext;

describe('ExtHost', () => {
  test('an extension adds a tool and a command; notify and sendUserMessage reach the chat', async () => {
    const { h, notes, sent } = host();
    await h.load(
      extFile(`export default function (parmanu) {
  parmanu.registerTool({ name: 'shout', description: 'Upper-cases text.', parameters: { type: 'object', properties: { text: { type: 'string' } } }, run: (a) => String(a.text).toUpperCase() });
  parmanu.registerCommand('hello', { description: 'say hello', run: (arg) => { parmanu.notify('hello ' + arg); parmanu.sendUserMessage('hi from ' + arg); } });
}`),
    );
    expect(h.warnings).toEqual([]);
    expect(h.tools.map((t) => t.schema.name)).toEqual(['shout']);
    expect(await h.tools[0]!.run({ text: 'hey' }, ctx)).toBe('HEY');
    await h.commands.get('hello')!.run('bob');
    expect(notes).toEqual(['dim:hello bob']);
    expect(sent).toEqual(['hi from bob']);
  });

  test('taken tool and command names, and bad names, are warnings', async () => {
    const { h } = host();
    await h.load(
      extFile(`export default function (parmanu) {
  parmanu.registerTool({ name: 'read', description: '', run: () => '' });
  parmanu.registerTool({ name: 'bad name', description: '', run: () => '' });
  parmanu.registerCommand('help', { description: '', run() {} });
  parmanu.registerCommand('Bad', { description: '', run() {} });
}`),
    );
    expect(h.tools).toEqual([]);
    expect(h.commands.size).toBe(0);
    expect(h.warnings).toHaveLength(4);
  });

  test('a file that does not load, or has no default function, is a warning', async () => {
    const { h } = host();
    await h.load(extFile('export default function ( {'));
    await h.load(extFile('export const x = 1;'));
    await h.load(extFile('export default function () { throw new Error("boom"); }'));
    expect(h.warnings).toHaveLength(3);
    expect(h.warnings[2]).toContain('boom');
    expect(h.loaded.map((x) => x.disabled)).toEqual([true]);
  });

  test('tool_call can block or change arguments; tool_result can change the output', async () => {
    const { h } = host();
    await h.load(
      extFile(`export default function (parmanu) {
  parmanu.on('tool_call', (e) => (e.name === 'bash' && e.args.cmd.includes('rm -rf') ? { block: 'no rm -rf' } : undefined));
  parmanu.on('tool_call', (e) => (e.name === 'read' ? { args: { ...e.args, path: 'b.js' } } : undefined));
  parmanu.on('tool_result', (e) => ({ out: e.out + ' [seen]' }));
}`),
    );
    const th = h.toolHooks()!;
    expect(await th.before('bash', { cmd: 'rm -rf /' })).toEqual({ block: 'Blocked by an extension: no rm -rf' });
    expect(await th.before('read', { path: 'a.js' })).toEqual({ args: { path: 'b.js' } });
    expect(await th.before('glob', { pattern: '*' })).toEqual({});
    expect(await th.after('read', {}, { out: 'x', ok: true })).toEqual({ out: 'x [seen]', ok: true });
  });

  test('a handler that throws turns its extension off, with a red note', async () => {
    const { h, notes } = host();
    await h.load(extFile(`export default function (parmanu) { parmanu.on('input', () => { throw new Error('bad handler'); }); }`));
    expect(await h.input('hi')).toEqual({ text: 'hi' });
    expect(notes[0]).toStartWith('red:');
    expect(notes[0]).toContain('bad handler');
    expect(h.listens('input')).toBe(false);
  });

  test('input handlers can rewrite or block a message', async () => {
    const { h } = host();
    await h.load(
      extFile(`export default function (parmanu) {
  parmanu.on('input', (e) => (e.text.startsWith('secret') ? { block: 'not that' } : { text: e.text + '!' }));
}`),
    );
    expect(await h.input('hi')).toEqual({ text: 'hi!' });
    expect(await h.input('secret plan')).toEqual({ block: 'not that', text: 'secret plan' });
  });

  test('ledger records go to listeners of their type and of "ledger", never to the tool_call event', async () => {
    const { h } = host();
    await h.load(
      extFile(`export const seen = [];
export default function (parmanu) {
  parmanu.on('edit', (r) => { seen.push('edit:' + r.path); });
  parmanu.on('ledger', (r) => { seen.push('all:' + r.t); });
  parmanu.on('tool_call', () => { seen.push('tool_call'); });
}`),
    );
    const mod = await import(h.loaded[0]!.path);
    h.ledger({ t: 'edit', ts: 1, path: 'a.js' });
    h.ledger({ t: 'tool_call', ts: 2, name: 'read' });
    await Bun.sleep(20);
    expect(mod.seen).toEqual(['edit:a.js', 'all:edit', 'all:tool_call']);
  });
});

describe('discoverExtensions', () => {
  test('global with includeGlobal, project only when trusted, then extra paths', () => {
    const base = mkdtempSync(join(tmpdir(), 'parmanu-extdisc-'));
    const root = join(base, 'repo');
    const parmanuHome = join(base, 'home');
    mkdirSync(join(root, '.anu', 'extensions'), { recursive: true });
    mkdirSync(join(parmanuHome, 'extensions'), { recursive: true });
    writeFileSync(join(parmanuHome, 'extensions', 'g.ts'), '');
    writeFileSync(join(parmanuHome, 'extensions', 'notes.md'), '');
    writeFileSync(join(root, '.anu', 'extensions', 'p.js'), '');
    writeFileSync(join(root, '.anu', 'extensions', 'types.d.ts'), '');
    expect(discoverExtensions({ root, parmanuHome, trusted: false, includeGlobal: true, extra: ['x.ts'] })).toEqual([
      join(parmanuHome, 'extensions', 'g.ts'),
      join(root, 'x.ts'),
    ]);
    expect(discoverExtensions({ root, parmanuHome, trusted: true, includeGlobal: false })).toEqual([join(root, '.anu', 'extensions', 'p.js')]);
  });
});
