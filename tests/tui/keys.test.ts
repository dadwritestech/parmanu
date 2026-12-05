import { describe, expect, test } from 'bun:test';
import { decode, type Key, keyId, KeyReader } from '../../src/tui/keys';

const ids = (s: string, final = false) => decode(s, final).keys.map(keyId);

describe('decode', () => {
  test('printable text, enter, backspace, tab', () => {
    expect(ids('ab')).toEqual(['a', 'b']);
    expect(ids('A')).toEqual(['shift+a']);
    expect(decode('A').keys[0]!.text).toBe('A');
    expect(ids('\r\x7f\t')).toEqual(['enter', 'backspace', 'tab']);
    expect(ids('\n')).toEqual(['ctrl+enter']);
    expect(ids('\b')).toEqual(['ctrl+backspace']);
  });

  test('ctrl letters', () => {
    expect(ids('\x03\x04\x0b\x15\x17')).toEqual(['ctrl+c', 'ctrl+d', 'ctrl+k', 'ctrl+u', 'ctrl+w']);
  });

  test('arrows, with and without modifiers', () => {
    expect(ids('\x1b[A\x1b[B\x1b[C\x1b[D')).toEqual(['up', 'down', 'right', 'left']);
    expect(ids('\x1b[1;2A')).toEqual(['shift+up']);
    expect(ids('\x1b[1;5C')).toEqual(['ctrl+right']);
    expect(ids('\x1b[1;3D')).toEqual(['alt+left']);
    expect(ids('\x1bOA')).toEqual(['up']);
  });

  test('tilde keys and shift+tab', () => {
    expect(ids('\x1b[3~\x1b[5~\x1b[6~\x1b[H\x1b[F')).toEqual(['delete', 'pageup', 'pagedown', 'home', 'end']);
    expect(ids('\x1b[Z')).toEqual(['shift+tab']);
  });

  test('kitty and modifyOtherKeys enter variants', () => {
    expect(ids('\x1b[13;2u')).toEqual(['shift+enter']);
    expect(ids('\x1b[13;5u')).toEqual(['ctrl+enter']);
    expect(ids('\x1b[27;2;13~')).toEqual(['shift+enter']);
    expect(ids('\x1b[99;5u')).toEqual(['ctrl+c']);
  });

  test('alt+key and the escape key', () => {
    expect(ids('\x1bb')).toEqual(['alt+b']);
    expect(ids('\x1b\x7f')).toEqual(['alt+backspace']);
    expect(decode('\x1b').keys).toEqual([]);
    expect(decode('\x1b').rest).toBe('\x1b');
    expect(ids('\x1b', true)).toEqual(['escape']);
  });

  test('an incomplete sequence is kept for the next chunk', () => {
    expect(decode('a\x1b[1;').rest).toBe('\x1b[1;');
    expect(ids('a\x1b[1;')).toEqual(['a']);
  });

  test('bracketed paste arrives as one key, CRLF normalised, never cut early', () => {
    const k = decode('\x1b[200~line1\r\nline2\x1b[201~x').keys;
    expect(k[0]).toEqual({ name: 'paste', text: 'line1\nline2' });
    expect(keyId(k[1]!)).toBe('x');
    const part = decode('\x1b[200~half', true);
    expect(part.keys).toEqual([]);
    expect(part.rest).toBe('\x1b[200~half');
  });

  test('non-ASCII characters', () => {
    expect(decode('é日').keys.map((k) => k.text)).toEqual(['é', '日']);
  });
});

describe('KeyReader', () => {
  test('joins a sequence split across chunks, and times out a lone escape', async () => {
    const got: Key[] = [];
    const r = new KeyReader((k) => got.push(k), 5);
    r.feed('\x1b[');
    r.feed('A');
    expect(got.map(keyId)).toEqual(['up']);
    r.feed('\x1b');
    expect(got.length).toBe(1);
    await Bun.sleep(20);
    expect(got.map(keyId)).toEqual(['up', 'escape']);
    r.dispose();
  });
});
