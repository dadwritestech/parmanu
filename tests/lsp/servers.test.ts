import { describe, expect, test } from 'bun:test';
import { languageId, parseServers, serverFor } from '../../src/lsp/servers';

const only = (...names: string[]) => (c: string) => (names.includes(c) ? `/bin/${c}` : null);

describe('servers', () => {
  test('languageId comes from the extension', () => {
    expect(['a.ts', 'b.TSX', 'c.mjs', 'd.py', 'e.rs', 'f.go', 'g.lua'].map(languageId)).toEqual([
      'typescript',
      'typescriptreact',
      'javascript',
      'python',
      'rust',
      'go',
      'lua',
    ]);
  });

  test('the first default found on PATH wins; none found names what to install', () => {
    const ts = serverFor('src/a.tsx', {}, only('typescript-language-server'));
    expect(ts).toEqual({
      kind: 'found',
      bin: '/bin/typescript-language-server',
      def: expect.objectContaining({ name: 'typescript-language-server', command: ['typescript-language-server', '--stdio'], langId: 'typescriptreact' }),
    });
    const py = serverFor('x.py', {}, only('pylsp'));
    expect(py.kind === 'found' && py.def.name).toBe('pylsp');
    const none = serverFor('x.py', {}, only());
    expect(none.kind === 'missing' && none.candidates.map((c) => c.install)).toEqual(['npm install -g pyright', 'pip install python-lsp-server']);
    expect(serverFor('x.lua', {}, only('lua-language-server'))).toEqual({ kind: 'none', ext: 'lua' });
  });

  test('ANU_LSP_SERVERS adds and replaces servers; a bad value is an error', () => {
    const o = parseServers('{".lua":["lua-language-server"],"py":["pylsp","--verbose"]}');
    expect(o).toEqual({ lua: ['lua-language-server'], py: ['pylsp', '--verbose'] });
    const lua = serverFor('m.lua', o, only('lua-language-server'));
    expect(lua.kind === 'found' && lua.def).toEqual({ name: 'lua-language-server', command: ['lua-language-server'], langId: 'lua', install: 'check the command in ANU_LSP_SERVERS.lua' });
    const py = serverFor('m.py', o, only('pyright-langserver', 'pylsp'));
    expect(py.kind === 'found' && py.def.command).toEqual(['pylsp', '--verbose']);
    expect(parseServers(undefined)).toEqual({});
    expect(() => parseServers('{oops')).toThrow('ANU_LSP_SERVERS is not valid JSON');
    expect(() => parseServers('{"py":"pylsp"}')).toThrow('ANU_LSP_SERVERS.py must be a non-empty array of strings');
  });
});
