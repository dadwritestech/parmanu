import { describe, expect, test } from 'bun:test';
import { decode, keyId } from '../../src/tui/keys';

const ids = (s: string) => decode(s).keys.map(keyId);

describe('SGR mouse reports', () => {
  test('the wheel scrolls; a modifier held during it does not matter', () => {
    expect(ids('\x1b[<64;10;5M\x1b[<65;10;5M')).toEqual(['wheelup', 'wheeldown']);
    expect(ids('\x1b[<80;1;1M')).toEqual(['wheelup']);
  });

  test('clicks and releases are dropped, and type nothing', () => {
    expect(ids('\x1b[<0;10;5M\x1b[<0;10;5ma')).toEqual(['a']);
  });

  test('a report cut between chunks waits for the rest', () => {
    expect(decode('\x1b[<64;1').rest).toBe('\x1b[<64;1');
  });
});
