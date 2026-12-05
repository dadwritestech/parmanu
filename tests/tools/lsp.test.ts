import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LspManager } from '../../src/lsp/manager';
import { lspEditHook, lspTool } from '../../src/tools/lsp';
import { makeCtx } from '../helpers/ctx';

const FAKE = join(import.meta.dir, '..', 'lsp', 'fake-server.ts');
const failure = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);
const managers: LspManager[] = [];

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'parmanu-lsptool-'));
  writeFileSync(join(root, 'box.ts'), 'class Box {\n  open() {}\n}\nconst b = new Box(); b.open();\n');
  const mgr = new LspManager(root, { servers: { ts: ['fake-ls', FAKE] }, which: (c) => (c === 'fake-ls' ? process.execPath : null), diagnosticsMs: 2_000 });
  managers.push(mgr);
  return { root, mgr, tool: lspTool(mgr), ctx: makeCtx(root) };
}

afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.close()));
});

describe('lsp tool', () => {
  test('definition and references are path:line:col lines with the source line', async () => {
    const { tool, ctx } = setup();
    expect(await tool.run({ op: 'definition', path: 'box.ts', line: 4, symbol: 'Box' }, ctx)).toBe('box.ts:1:3: class Box {');
    expect(await tool.run({ op: 'references', path: 'box.ts', line: 4, character: 15 }, ctx)).toBe('box.ts:1:3: class Box {\nbox.ts:2:1: open() {}');
  });

  test('hover, the outline, workspace symbols and diagnostics', async () => {
    const { tool, ctx, root } = setup();
    expect(await tool.run({ op: 'hover', path: 'box.ts', line: 4 }, ctx)).toBe('```ts\nconst answer: number\n```');
    expect(await tool.run({ op: 'symbols', path: 'box.ts' }, ctx)).toBe('class Box  line 1\n  method open  line 2');
    expect(await tool.run({ op: 'symbols', path: 'box.ts', query: 'Bo' }, ctx)).toBe('function BoThing  box.ts:2');
    expect(await tool.run({ op: 'diagnostics', path: 'box.ts' }, ctx)).toBe('no errors or warnings in box.ts');
    writeFileSync(join(root, 'box.ts'), 'class Box {}\nlet BAD = 1;\nMEH\n');
    expect(await tool.run({ op: 'diagnostics', path: 'box.ts' }, ctx)).toBe(
      'box.ts:2:5: error: BAD is not allowed [fake]\nbox.ts:3:1: warning: MEH is discouraged',
    );
  });

  test('bad arguments and a missing server are errors the model reads', async () => {
    const { tool, ctx } = setup();
    expect(await failure(tool.run({ op: 'rename', path: 'box.ts' }, ctx))).toBe('op must be one of: definition, references, hover, symbols, diagnostics');
    expect(await failure(tool.run({ op: 'hover', path: 'box.ts' }, ctx))).toBe('definition, references and hover need line (1-based)');
    expect(await failure(tool.run({ op: 'hover', path: 'box.ts', line: 1, symbol: 'Nope' }, ctx))).toBe('`Nope` is not on line 1: class Box {');
    expect(await failure(tool.run({ op: 'symbols', query: 'x' }, ctx))).toBe('symbols with query needs path: any file of the language to search, e.g. src/index.ts');
    expect(await failure(tool.run({ op: 'diagnostics', path: 'main.go' }, ctx))).toBe('no go language server is installed. Install gopls (go install golang.org/x/tools/gopls@latest)');
  });

  test('the edit hook adds the errors an edit leaves, and nothing otherwise', async () => {
    const { mgr, root } = setup();
    const hook = lspEditHook(mgr, root);
    writeFileSync(join(root, 'box.ts'), 'class Box {}\nBAD\n');
    const res = await hook.after('edit', { path: 'box.ts' }, { out: 'edited box.ts', ok: true });
    expect(res.out).toBe('edited box.ts\n\nThe language server reports 1 error in box.ts now:\nbox.ts:2:1: error: BAD is not allowed [fake]');
    writeFileSync(join(root, 'box.ts'), 'class Box {}\n');
    expect((await hook.after('write', { path: 'box.ts' }, { out: 'wrote', ok: true })).out).toBe('wrote');
    expect((await hook.after('edit', { path: 'box.ts' }, { out: 'no match', ok: false })).out).toBe('no match');
    expect((await hook.after('read', { path: 'box.ts' }, { out: 'text', ok: true })).out).toBe('text');
    expect((await hook.after('edit', { path: 'notes.md' }, { out: 'edited', ok: true })).out).toBe('edited');
    expect(await hook.before('edit', {})).toEqual({});
  });
});
