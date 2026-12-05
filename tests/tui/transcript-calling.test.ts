import { describe, expect, test } from 'bun:test';
import { partialArgs, Transcript } from '../../src/tui/transcript';

const plain = (lines: string[]) => lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''));

describe('a tool call while it streams', () => {
  test('partialArgs reads the path and the text written so far, even cut mid-escape', () => {
    expect(partialArgs('{"path": "a/b.html", "content": "<h1>\\n  hi \\"x\\"\\n  li')).toEqual({
      path: 'a/b.html',
      body: '<h1>\n  hi "x"\n  li',
    });
    expect(partialArgs('{"path": "a.ts", "content": "x\\')).toEqual({ path: 'a.ts', body: 'x' });
    expect(partialArgs('{"pa')).toEqual({ path: '', body: '' });
  });

  test('shows the call being written, then the finished tool in its place', () => {
    const t = new Transcript();
    t.apply({ t: 'delta', tool: 'write', toolArgs: '{"path": "sun.html", "content": "<html>\\n<body>' });
    t.apply({ t: 'delta', tool: 'write', toolArgs: '\\n<p>sun</p>' });
    const live = plain(t.render(80));
    expect(live[0]).toContain('… write sun.html · 24 chars');
    expect(live.slice(1)).toEqual(['  <html>', '  <body>', '  <p>sun</p>']);
    t.apply({ t: 'ledger', r: { t: 'tool_call', name: 'write', args: { path: 'sun.html' }, ok: true, output: 'wrote' } as never });
    expect(t.entries.map((e) => e.k)).toEqual(['tool']);
  });

  test('a turn that ends before the call runs leaves no live call behind', () => {
    const t = new Transcript();
    t.apply({ t: 'delta', tool: 'write', toolArgs: '{"path": "x"' });
    t.apply({ t: 'error', message: 'stopped' });
    expect(t.entries.map((e) => e.k)).toEqual(['note']);
  });
});

test('a tool whose arguments the ledger cut short still shows its path', async () => {
  const { argSummary } = await import('../../src/tui/transcript');
  expect(argSummary({ _truncated: '{"path":"planets.html","content":"<!DOCTYPE html>' })).toBe('planets.html');
});
