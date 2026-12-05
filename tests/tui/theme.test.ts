import { afterEach, describe, expect, test } from 'bun:test';
import { banner, where } from '../../src/tui/banner';
import { cite, fail, highlight, muted, pass, setColor, setDepth } from '../../src/tui/style';
import { DARK, detectDepth, LIGHT, sgrFor } from '../../src/tui/theme';
import { stripAnsi, width } from '../../src/tui/width';

afterEach(() => {
  setColor(true);
  setDepth(detectDepth(process.env));
});

describe('identity tokens', () => {
  test('the locked receipts values', () => {
    expect(LIGHT).toMatchObject({ ink: '#1f2328', cite: '#2a78d6', highlight: '#f5d90a', void: '#d1343f', pass: '#1baf7a', paper: '#ffffff' });
    expect(DARK.highlight).toBe('#f5d90a');
    expect(Object.keys(DARK).sort()).toEqual(Object.keys(LIGHT).sort());
  });

  test('colour depth from the environment', () => {
    expect(detectDepth({ NO_COLOR: '1', COLORTERM: 'truecolor' })).toBe('none');
    expect(detectDepth({ TERM: 'dumb' })).toBe('none');
    expect(detectDepth({ COLORTERM: 'truecolor' })).toBe('truecolor');
    expect(detectDepth({ COLORTERM: '24bit' })).toBe('truecolor');
    expect(detectDepth({ WT_SESSION: 'abc' })).toBe('truecolor');
    expect(detectDepth({ TERM_PROGRAM: 'vscode' })).toBe('truecolor');
    expect(detectDepth({ TERM: 'xterm-256color' })).toBe('256');
    expect(detectDepth({})).toBe('256');
  });

  test('truecolor draws the hex value; 256 colours draw the spec fallback', () => {
    expect(sgrFor('cite', 'truecolor')).toBe('38;2;42;120;214');
    expect(sgrFor('highlight', 'truecolor', true)).toBe('48;2;245;217;10');
    expect(sgrFor('cite', '256')).toBe('38;5;33');
    expect(sgrFor('highlight', '256')).toBe('38;5;220');
    expect(sgrFor('void', '256')).toBe('38;5;167');
    expect(sgrFor('pass', '256')).toBe('38;5;36');
    expect(sgrFor('ink3', '256')).toBe('38;5;245');
    expect(sgrFor('paper', '256')).toBe('');
    expect(sgrFor('cite', 'none')).toBe('');
  });
});

describe('token styles', () => {
  test('each role wraps its text, and turns off with setColor(false)', () => {
    setDepth('truecolor');
    expect(cite('x')).toBe('\x1b[38;2;42;120;214mx\x1b[39m');
    expect(pass('x')).toBe('\x1b[38;2;27;175;122mx\x1b[39m');
    expect(fail('x')).toBe('\x1b[38;2;209;52;63mx\x1b[39m');
    expect(muted('x')).toBe('\x1b[38;2;124;131;139mx\x1b[39m');
    expect(highlight('x')).toBe('\x1b[48;2;245;217;10;38;2;31;35;40mx\x1b[39;49m');
    setDepth('256');
    expect(highlight('x')).toBe('\x1b[48;5;220;38;5;235mx\x1b[39;49m');
    setColor(false);
    for (const f of [cite, pass, fail, muted, highlight]) expect(f('x')).toBe('x');
  });

  test('depth none draws plain text', () => {
    setDepth('none');
    expect(cite('x') + highlight('y')).toBe('xy');
  });
});

describe('banner', () => {
  test('the receipt with two square eyes, the wordmark, the model and where it runs', () => {
    const lines = banner('qwen3.5-9b', 'http://localhost:8080/v1').map(stripAnsi);
    expect(lines).toEqual(['┌──────┐', '│ ▪  ▪ │ parmanu', '│ ════ │ qwen3.5-9b, local', '└╱╲╱╲╱╲┘']);
    for (const l of lines.slice(0, 4)) expect(width(l.slice(0, 8))).toBe(8);
  });

  test('where: local for this machine, else the host', () => {
    expect(where('http://127.0.0.1:8080/v1')).toBe('local');
    expect(where('http://[::1]:8080/v1')).toBe('local');
    expect(where('https://api.openai.com/v1')).toBe('api.openai.com');
    expect(where('not a url')).toBe('not a url');
  });
});
