import { describe, expect, test } from 'bun:test';
import type { RunResult } from '../../src/foreman/shared';
import { argSummary, Transcript } from '../../src/tui/transcript';
import { stripAnsi } from '../../src/tui/width';

const res = (status: RunResult['status'], summary: string): RunResult => ({ status, verified: false, changed: [], falseClaims: 0, asks: 0, assumptions: 0, summary });
const text = (t: Transcript, w = 60) => t.render(w).map(stripAnsi);

describe('Transcript', () => {
  test('streamed deltas become one answer; the assistant event finalizes it', () => {
    const t = new Transcript();
    t.apply({ t: 'user', text: 'hi' });
    t.apply({ t: 'delta', reasoning: 'let me think' });
    t.apply({ t: 'delta', content: 'Hel' });
    t.apply({ t: 'delta', content: 'lo' });
    expect(text(t)).toContain('Hello');
    t.apply({ t: 'assistant', text: 'Hello there', toolCalls: [] });
    expect(t.entries.map((e) => e.k)).toEqual(['user', 'thinking', 'assistant']);
    const lines = text(t);
    expect(lines[0]).toBe('> hi');
    expect(lines).toContain('  ▸ thought for 1 line (ctrl+o to show)');
    expect(lines.at(-1)).toBe('Hello there');
    expect(t.answer()).toBe('Hello there');
  });

  test('an empty streamed reply (only tool calls) is removed', () => {
    const t = new Transcript();
    t.apply({ t: 'delta', content: ' ' });
    t.apply({ t: 'assistant', text: '', toolCalls: [] });
    expect(t.entries).toEqual([]);
  });

  test('tool calls show a header; failures show their first line; ctrl+o shows output', () => {
    const t = new Transcript();
    t.apply({ t: 'ledger', r: { t: 'tool_call', ts: 0, name: 'bash', args: { cmd: 'bun test' }, ok: false, output: 'error: boom\nmore' } });
    t.apply({ t: 'ledger', r: { t: 'tool_call', ts: 0, name: 'read', args: { path: 'a.ts' }, ok: true, output: '1 x\n2 y' } });
    expect(text(t)).toEqual(['✗ bash bun test', '  error: boom', '✓ read a.ts']);
    t.expanded = true;
    expect(text(t)).toEqual(['✗ bash bun test', '  error: boom', '  more', '✓ read a.ts', '  1 x', '  2 y']);
  });

  test('ledger noise is skipped; other records become dim notes', () => {
    const t = new Transcript();
    expect(t.apply({ t: 'ledger', r: { t: 'llm', ts: 0, turn: 1 } })).toBe(false);
    expect(t.apply({ t: 'ledger', r: { t: 'check', ts: 0, code: 1 } })).toBe(true);
    expect(text(t)).toEqual(['✗ check exit 1']);
  });

  test('done adds a summary that differs from the answer; other statuses are notes; errors say how to go on', () => {
    const t = new Transcript();
    t.apply({ t: 'assistant', text: 'Fixed it.', toolCalls: [] });
    t.apply({ t: 'done', res: res('done', 'Fixed it.') });
    expect(t.entries).toHaveLength(1);
    t.apply({ t: 'done', res: res('stopped', 'Interrupted.') });
    t.apply({ t: 'error', message: 'connection refused' });
    expect(text(t, 120).slice(-2)).toEqual(['stopped: Interrupted.', 'connection refused. The session is saved; send a message to continue.']);
  });

  test('replay rebuilds messages, tools and summaries from the ledger', () => {
    const t = new Transcript();
    t.note('old');
    t.replay([
      { t: 'run_start', ts: 0, task: 'first task', mode: 'agent' },
      { t: 'tool_call', ts: 0, name: 'read', args: { path: 'x' }, ok: true, output: '' },
      { t: 'final', ts: 0, summary: 'did the first' },
      { t: 'user_message', ts: 0, text: 'and then?' },
      { t: 'run_start', ts: 0, task: 'and then?', mode: 'continue' },
      { t: 'final', ts: 0, summary: 'did the second' },
    ]);
    expect(t.entries.map((e) => e.k)).toEqual(['user', 'tool', 'assistant', 'user', 'assistant']);
    expect(t.answer()).toBe('did the second');
  });

  test('multi-line notes and messages render as separate lines, never with a line break inside', () => {
    const t = new Transcript();
    t.apply({ t: 'user', text: 'one' + String.fromCharCode(10) + 'two' });
    t.note('a' + String.fromCharCode(10) + '  b');
    const lines = text(t);
    expect(lines).toEqual(['> one', '  two', '', 'a', '  b']);
    for (const l of t.render(60)) expect(l.includes(String.fromCharCode(10))).toBe(false);
  });

  test('argSummary picks the telling argument', () => {
    expect(argSummary({ path: 'a.ts', old: 'x' })).toBe('a.ts');
    expect(argSummary({ cmd: 'ls\npwd' })).toBe('ls');
    expect(argSummary({ n: 1 })).toBe('{"n":1}');
  });
});
