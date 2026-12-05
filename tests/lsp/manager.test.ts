import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LspManager, uriKey } from '../../src/lsp/manager';
import { LspRpc } from '../../src/lsp/rpc';

const FAKE = join(import.meta.dir, 'fake-server.ts');
const failure = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);

/** A project with a manager whose .ts server is the fake one; started records every server it starts. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'parmanu-lsp-'));
  const started: LspRpc[] = [];
  const mgr = new LspManager(root, {
    servers: { ts: ['fake-ls', FAKE] },
    which: (c) => (c === 'fake-ls' ? process.execPath : null),
    diagnosticsMs: 2_000,
    spawn: (cmd, cwd) => {
      const rpc = LspRpc.spawn(cmd, cwd);
      started.push(rpc);
      return rpc;
    },
  });
  return { root, mgr, started };
}

describe('LspManager', () => {
  test('diagnostics follow the file on disk; one server serves every file of its language', async () => {
    const { root, mgr, started } = setup();
    const a = join(root, 'a.ts');
    writeFileSync(a, 'const x = 1;\nBAD here\nMEH\n');
    expect((await mgr.diagnostics(a)).map((d) => [d.range.start.line, d.severity, d.message])).toEqual([
      [1, 1, 'BAD is not allowed'],
      [2, 2, 'MEH is discouraged'],
    ]);
    writeFileSync(a, 'const x = 1;\n');
    expect(await mgr.diagnostics(a)).toEqual([]);
    expect(await mgr.diagnostics(a)).toEqual([]);
    const b = join(root, 'b.ts');
    writeFileSync(b, 'BAD\n');
    expect(await mgr.diagnostics(b)).toHaveLength(1);
    expect(started).toHaveLength(1);
    expect(mgr.running()).toEqual(['fake-ls']);
    await mgr.close();
    expect(started[0]!.gone).toContain('exited');
    expect(mgr.running()).toEqual([]);
  });

  test('file requests carry the document; workspace requests go to the language server', async () => {
    const { root, mgr } = setup();
    const a = join(root, 'a.ts');
    writeFileSync(a, 'export const answer = 42;\n');
    const def = (await mgr.request(a, 'textDocument/definition', { position: { line: 0, character: 14 } })) as { uri: string }[];
    expect(uriKey(def[0]!.uri)).toBe(uriKey(pathToFileURL(a).href));
    const syms = (await mgr.workspace(a, 'workspace/symbol', { query: 'Ans' })) as { name: string }[];
    expect(syms.map((s) => s.name)).toEqual(['AnsThing']);
    expect(await failure(mgr.request(a, 'textDocument/nope'))).toBe('fake-ls: textDocument/nope: no method textDocument/nope');
    expect(await failure(mgr.request(join(root, 'gone.ts'), 'textDocument/hover'))).toStartWith('no such file:');
    await mgr.close();
  });

  test('no server for the extension, or none installed, says what to do', async () => {
    const { root, mgr } = setup();
    expect(await failure(mgr.diagnostics(join(root, 'x.lua')))).toBe(
      `no language server is set up for .lua files; add one with ANU_LSP_SERVERS, e.g. anu config set env.ANU_LSP_SERVERS '{"lua":["<server>","--stdio"]}'`,
    );
    expect(await failure(mgr.diagnostics(join(root, 'x.go')))).toBe('no go language server is installed. Install gopls (go install golang.org/x/tools/gopls@latest)');
    const broken = new LspManager(root, { servers: { ts: ['nope-ls'] }, which: () => '/no/such/nope-ls' });
    expect(await failure(broken.diagnostics(join(root, 'a.ts')))).toStartWith('nope-ls did not start: the language server could not start');
  });

  test('uriKey treats differently spelled URIs of one file as one', () => {
    if (process.platform === 'win32') expect(uriKey('file:///d%3A/Keel/a.ts')).toBe(uriKey('file:///D:/keel/A.ts'));
    else expect(uriKey('file:///tmp/a%20b.ts')).toBe('/tmp/a b.ts');
    expect(uriKey('untitled:1')).toBe('untitled:1');
  });
});
