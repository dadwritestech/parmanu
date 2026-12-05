import { describe, expect, test } from 'bun:test';
import { inline, renderMarkdown } from '../../src/tui/markdown';
import { stripAnsi, width } from '../../src/tui/width';

const plain = (md: string, w = 40) => renderMarkdown(md, w).map(stripAnsi);

describe('renderMarkdown', () => {
  test('paragraph lines are joined and wrapped', () => {
    expect(plain('one two\nthree four', 9)).toEqual(['one two', 'three', 'four']);
  });

  test('blank lines separate paragraphs, without trailing blanks', () => {
    expect(plain('a\n\n\nb\n\n')).toEqual(['a', '', 'b']);
  });

  test('headings, bullets with a hanging indent, numbered lists', () => {
    expect(plain('# Title')).toEqual(['Title']);
    expect(plain('- first item that wraps around', 14)).toEqual(['• first item', '  that wraps', '  around']);
    expect(plain('1. one\n2. two')).toEqual(['1. one', '2. two']);
  });

  test('code fences keep their lines and get a frame', () => {
    expect(plain('```ts\nconst a = 1;\n  b();\n```')).toEqual(['┌ ts', '│ const a = 1;', '│   b();', '└']);
  });

  test('quotes and rules', () => {
    expect(plain('> said')).toEqual(['│ said']);
    expect(plain('---', 10)).toEqual(['─'.repeat(10)]);
  });

  test('no line is wider than the width', () => {
    const md = '# A heading that is quite long\n\nSome **bold** text and `code` and a [link](http://x.y/z) in a paragraph.\n\n- a list item with many words in it';
    for (const l of renderMarkdown(md, 16)) expect(width(l)).toBeLessThanOrEqual(16);
  });
});

describe('inline', () => {
  test('code, bold, italic and links lose their markers', () => {
    expect(stripAnsi(inline('use `x*y` and **b** and *i*'))).toBe('use x*y and b and i');
    expect(stripAnsi(inline('[docs](http://a.b)'))).toBe('docs (http://a.b)');
    expect(stripAnsi(inline('2 * 3 * 4'))).toBe('2 * 3 * 4');
  });
});
