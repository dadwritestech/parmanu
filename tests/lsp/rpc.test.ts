import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { LspRpc } from '../../src/lsp/rpc';

const FAKE = [process.execPath, join(import.meta.dir, 'fake-server.ts')];
/** The error message a request ends with (bun's expect().rejects waits forever on a promise that rejects later). */
const failure = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);

describe('LspRpc', () => {
  test('requests get their results, notifications reach handlers, server requests are answered', async () => {
    const rpc = LspRpc.spawn(FAKE, import.meta.dir);
    const init = (await rpc.request('initialize', { processId: null })) as { serverInfo: { name: string } };
    expect(init.serverInfo.name).toBe('fake');
    rpc.notify('initialized', {});
    const got: unknown[] = [];
    rpc.on('textDocument/publishDiagnostics', (p) => got.push(p));
    rpc.notify('textDocument/didOpen', { textDocument: { uri: 'file:///a.ts', languageId: 'typescript', version: 1, text: 'ok\nBAD é\n' } });
    await new Promise((r) => setTimeout(r, 300));
    expect(got).toHaveLength(1);
    expect((got[0] as { diagnostics: { message: string }[] }).diagnostics.map((d) => d.message)).toEqual(['BAD is not allowed']);
    expect(await rpc.request('config', null)).toBe(true);
    expect(await failure(rpc.request('nope', null))).toBe('nope: no method nope');
    await rpc.close();
    expect(rpc.gone).toContain('exited');
  });

  test('a request times out; a dead server rejects at once', async () => {
    const rpc = LspRpc.spawn(FAKE, import.meta.dir, 200);
    expect(await failure(rpc.request('slow', null))).toBe('slow timed out after 200 ms');
    await rpc.close();
    expect(await failure(rpc.request('initialize', {}))).toStartWith('the language server exited');
    const none = LspRpc.spawn(['no-such-language-server-xyz'], import.meta.dir);
    expect(await failure(none.request('initialize', {}))).toStartWith('the language server could not start');
  });
});
