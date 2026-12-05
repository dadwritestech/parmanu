import { describe, expect, test } from 'bun:test';
import { pad, stripAnsi, truncate, width, wrap } from '../../src/tui/width';

const RED = '\x1b[31m';
const RESET = '\x1b[0m';

describe('width', () => {
  test('counts columns, not code units', () => {
    expect(width('abc')).toBe(3);
    expect(width(`${RED}abc${RESET}`)).toBe(3);
    expect(width('日本')).toBe(4);
    expect(width('\u{1F44D}')).toBe(2);
    expect(width('e\u0301')).toBe(1);
    expect(width('\u2764\uFE0F')).toBe(2);
    expect(width('\x1b]8;;http://x\x07link\x1b]8;;\x07')).toBe(4);
  });

  test('truncate cuts to the width, with an ellipsis, and resets styles', () => {
    expect(truncate('hello world', 20)).toBe('hello world');
    expect(truncate('hello world', 8)).toBe(`hello w${RESET}…`);
    expect(width(truncate('日本語テキスト', 7))).toBeLessThanOrEqual(7);
    expect(stripAnsi(truncate(`${RED}hello world${RESET}`, 6))).toBe('hello…');
  });

  test('pad fills to the width and cuts when longer', () => {
    expect(pad('ab', 4)).toBe('ab  ');
    expect(width(pad('abcdef', 4))).toBe(4);
  });

  test('wrap breaks at spaces and inside words that are too long', () => {
    expect(wrap('the quick brown fox', 10)).toEqual(['the quick', 'brown fox']);
    expect(wrap('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrap('short', 10)).toEqual(['short']);
    for (const l of wrap('a long line of words that keeps going and going', 12)) expect(width(l)).toBeLessThanOrEqual(12);
  });

  test('wrap carries a style across a break', () => {
    const lines = wrap(`${RED}aaaa bbbb${RESET}`, 5);
    expect(lines.map(stripAnsi)).toEqual(['aaaa', 'bbbb']);
    expect(lines[0]!.endsWith(RESET)).toBe(true);
    expect(lines[1]!.startsWith(RED)).toBe(true);
  });
});
