import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IMAGE_MAX_BYTES, atImages, imageMime, toAttachment } from '../../src/tui/images';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const GIF = new TextEncoder().encode('GIF89a....');
const WEBP = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ');

describe('images', () => {
  test('imageMime reads the first bytes', () => {
    expect(imageMime(PNG)).toBe('image/png');
    expect(imageMime(JPEG)).toBe('image/jpeg');
    expect(imageMime(GIF)).toBe('image/gif');
    expect(imageMime(WEBP)).toBe('image/webp');
    expect(imageMime(new TextEncoder().encode('RIFF\0\0\0\0WAVE'))).toBeNull();
    expect(imageMime(new TextEncoder().encode('hello'))).toBeNull();
    expect(imageMime(new Uint8Array())).toBeNull();
  });

  test('toAttachment encodes base64 and refuses what is not an image or too large', () => {
    expect(toAttachment('a.png', PNG)).toEqual({ name: 'a.png', mime: 'image/png', data: Buffer.from(PNG).toString('base64'), bytes: PNG.length });
    expect(() => toAttachment('notes.png', new TextEncoder().encode('text'))).toThrow('notes.png is not a PNG, JPEG, GIF or WebP image');
    const big = new Uint8Array(IMAGE_MAX_BYTES + 1);
    big.set(PNG);
    expect(() => toAttachment('big.png', big)).toThrow('images over 10 MB are not sent');
  });

  test('atImages finds @image paths that exist, and reports the rest', () => {
    const root = mkdtempSync(join(tmpdir(), 'parmanu-img-'));
    writeFileSync(join(root, 'shot.png'), PNG);
    writeFileSync(join(root, 'fake.jpg'), 'not a picture');
    const r = atImages('look at @shot.png and @missing.gif, not @src/math.js or me@x.png; also @fake.jpg', root);
    expect(r.images.map((i) => [i.name, i.mime])).toEqual([['shot.png', 'image/png']]);
    expect(r.errors).toEqual(['@missing.gif: no such file', 'fake.jpg is not a PNG, JPEG, GIF or WebP image']);
    expect(atImages(`@${join(root, 'shot.png')}`, '/elsewhere').images).toHaveLength(1);
    expect(atImages('no pictures here', root)).toEqual({ images: [], errors: [] });
  });
});
