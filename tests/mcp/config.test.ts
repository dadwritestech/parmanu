import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expandVars, parseMcpFile, readMcpConfig } from '../../src/mcp/config';

const write = (path: string, servers: unknown) => writeFileSync(path, JSON.stringify({ mcpServers: servers }));

describe('MCP config', () => {
  test('${VAR} and ${VAR:-default} expand; an unset variable with no default is reported', () => {
    const missing = new Set<string>();
    expect(expandVars('${A}/${B:-b}/${C}', { A: 'a' }, missing)).toBe('a/b/');
    expect([...missing]).toEqual(['C']);
  });

  test('stdio and http servers parse; sse and bad entries are skipped with a warning', () => {
    const warnings: string[] = [];
    const text = JSON.stringify({
      mcpServers: {
        fs: { command: 'npx', args: ['-y', 'server-fs', '${ROOT}'], env: { TOKEN: '${TOKEN}' } },
        gh: { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ${GH}' } },
        old: { type: 'sse', url: 'https://example.test/sse' },
        empty: {},
        'bad name': { command: 'x' },
      },
    });
    const s = parseMcpFile(text, 'f.json', { ROOT: '/r', TOKEN: 't' }, (w) => warnings.push(w));
    expect(s).toEqual([
      { name: 'fs', type: 'stdio', command: 'npx', args: ['-y', 'server-fs', '/r'], env: { TOKEN: 't' }, source: 'f.json' },
      { name: 'gh', type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ' }, source: 'f.json' },
    ]);
    expect(warnings.join('\n')).toContain('"gh" uses unset variables: GH');
    expect(warnings.join('\n')).toContain('"old" uses the old SSE transport');
    expect(warnings.join('\n')).toContain('"empty" needs a "command"');
    expect(warnings.join('\n')).toContain('"bad name" may only use');
    expect(parseMcpFile('{', 'g.json', {}, (w) => warnings.push(w))).toEqual([]);
    expect(warnings.at(-1)).toContain('g.json: not JSON');
  });

  test('.anu/mcp.json wins over .mcp.json, which wins over the user file; an untrusted project is not started', () => {
    const root = mkdtempSync(join(tmpdir(), 'parmanu-mcp-'));
    const home = mkdtempSync(join(tmpdir(), 'parmanu-mcph-'));
    mkdirSync(join(root, '.anu'));
    write(join(home, 'mcp.json'), { a: { command: 'user-a' }, u: { command: 'user-u' } });
    write(join(root, '.mcp.json'), { a: { command: 'claude-a' }, b: { command: 'claude-b' } });
    write(join(root, '.anu', 'mcp.json'), { b: { command: 'parmanu-b' } });
    const base = { root, parmanuHome: home, includeGlobal: true, env: {} };
    const t = readMcpConfig({ ...base, trusted: true });
    expect(t.servers.map((s) => [s.name, s.type === 'stdio' ? s.command : ''])).toEqual([
      ['a', 'claude-a'],
      ['u', 'user-u'],
      ['b', 'parmanu-b'],
    ]);
    expect(t.warnings).toEqual([]);
    const u = readMcpConfig({ ...base, trusted: false, extra: [join(root, 'missing.json')] });
    expect(u.servers.map((s) => s.name)).toEqual(['a', 'u']);
    expect(u.warnings[0]).toContain('trust it (anu trust) to start them');
    expect(u.warnings[1]).toContain('MCP config not found');
  });
});
