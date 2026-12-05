import { describe, expect, test } from 'bun:test';
import { Renderer } from '../../src/tui/render';
import { bold, red, setColor } from '../../src/tui/style';
import { FakeTerminal } from '../helpers/fake-term';

describe('Renderer', () => {
  test('draws a frame, then rewrites only the rows that changed', () => {
    const t = new FakeTerminal(20, 4);
    const r = new Renderer(t);
    r.draw(['one', 'two', 'three']);
    expect(t.screen()).toEqual(['one', 'two', 'three', '']);
    t.written = '';
    r.draw(['one', 'TWO', 'three']);
    expect(t.screen()).toEqual(['one', 'TWO', 'three', '']);
    expect(t.written).toContain('\x1b[2;1H');
    expect(t.written).not.toContain('\x1b[1;1H');
    expect(t.written).not.toContain('\x1b[3;1H');
  });

  test('a shorter line clears the rest of the old one', () => {
    const t = new FakeTerminal(20, 2);
    const r = new Renderer(t);
    r.draw(['a long line here']);
    r.draw(['short']);
    expect(t.screen()[0]).toBe('short');
  });

  test('lines wider than the screen are cut; a resize repaints everything', () => {
    const t = new FakeTerminal(5, 2);
    const r = new Renderer(t);
    r.draw(['abcdefgh', 'x']);
    expect(t.screen()).toEqual(['abcde', 'x']);
    t.resize(8, 2);
    t.written = '';
    r.draw(['abcdefgh', 'x']);
    expect(t.written).toContain('\x1b[2J');
    expect(t.screen()).toEqual(['abcdefgh', 'x']);
  });

  test('frames are wrapped in synchronized output', () => {
    const t = new FakeTerminal(10, 1);
    new Renderer(t).draw(['x']);
    expect(t.written.startsWith('\x1b[?2026h')).toBe(true);
    expect(t.written.endsWith('\x1b[?2026l')).toBe(true);
  });
});

describe('style', () => {
  test('styles wrap text, and setColor(false) turns them off', () => {
    setColor(true);
    expect(bold('x')).toBe('\x1b[1mx\x1b[22m');
    expect(red('x')).toBe('\x1b[31mx\x1b[39m');
    setColor(false);
    expect(bold('x')).toBe('x');
    setColor(true);
  });
});
