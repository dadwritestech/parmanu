import { expect, test } from 'bun:test';
import { collapseOld, estTokens, trimOutput } from '../../src/capsule/trim';
import type { Message } from '../../src/llm/types';

test('estTokens is chars/4 rounded up', () => {
  expect(estTokens('abcde')).toBe(2);
});

test('short output is unchanged', () => {
  expect(trimOutput('hello', 10)).toBe('hello');
});

test('long output keeps head and tail with an elision note', () => {
  const text = 'H'.repeat(1000) + 'M'.repeat(5000) + 'T'.repeat(1000);
  const out = trimOutput(text, 500); // 2000 chars
  expect(out.startsWith('H'.repeat(800))).toBe(true);
  expect(out.endsWith('T'.repeat(1000))).toBe(true);
  expect(out).toContain('characters elided');
  expect(out.length).toBeLessThan(2100);
});

test('collapseOld shrinks old tool results only when over 75% of the target', () => {
  const big = 'x'.repeat(4000);
  const msgs: Message[] = [
    { role: 'system', content: 's' },
    { role: 'tool', content: `first line\n${big}`, toolCallId: '1' },
    { role: 'tool', content: big, toolCallId: '2' },
    { role: 'tool', content: big, toolCallId: '3' },
  ];
  expect(collapseOld(msgs, 100_000)).toBe(msgs);
  const out = collapseOld(msgs, 2000);
  expect(out[1].content).toStartWith('[old tool output collapsed: first line');
  expect(out[2].content).toBe(big);
  expect(out[3].content).toBe(big);
});
