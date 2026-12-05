import { describe, expect, test } from 'bun:test';
import { parseToolCallsFromText } from '../../src/llm/toolparse';

describe('parseToolCallsFromText', () => {
  test('parses qwen-style tool_call tags', () => {
    const r = parseToolCallsFromText('Let me look.\n<tool_call>{"name": "read", "arguments": {"path": "a.py"}}</tool_call>');
    expect(r.failures).toBe(0);
    expect(r.calls.map((c) => [c.name, c.args])).toEqual([['read', { path: 'a.py' }]]);
  });

  test('parses a fenced json block with name and args', () => {
    const r = parseToolCallsFromText('```json\n{"name":"grep","args":{"pattern":"foo"}}\n```');
    expect(r.calls.map((c) => [c.name, c.args])).toEqual([['grep', { pattern: 'foo' }]]);
  });

  test('accepts arguments encoded as a JSON string', () => {
    const r = parseToolCallsFromText('<tool_call>{"name":"read","arguments":"{\\"path\\":\\"b.ts\\"}"}</tool_call>');
    expect(r.calls[0].args).toEqual({ path: 'b.ts' });
  });

  test('counts broken JSON as a failure', () => {
    const r = parseToolCallsFromText('<tool_call>{"name": "read", "arguments": {"path": }</tool_call>');
    expect(r.calls).toEqual([]);
    expect(r.failures).toBe(1);
  });

  test('ignores fenced code that is not a tool call', () => {
    const r = parseToolCallsFromText('```js\nconst x = 1;\n```');
    expect(r.calls).toEqual([]);
    expect(r.failures).toBe(0);
  });

  test('gives every call a unique id', () => {
    const r = parseToolCallsFromText('<tool_call>{"name":"a","arguments":{}}</tool_call><tool_call>{"name":"b","arguments":{}}</tool_call>');
    expect(r.calls.length).toBe(2);
    expect(r.calls[0].id).not.toBe(r.calls[1].id);
  });
});
