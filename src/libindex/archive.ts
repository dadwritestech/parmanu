import { gunzipSync, inflateRawSync } from 'node:zlib';

/** An archive's files by path. Entries are decompressed on demand, so listing a 20 MB jar costs nothing. */
export type Files = Map<string, () => Buffer>;

/**
 * Jars, wheels and Go module zips. Reads the central directory (the local headers' sizes may be zero when the writer
 * streamed), stored and deflated entries only, which is every packaging tool's output.
 */
export function readZip(buf: Buffer): Files {
  const files: Files = new Map();
  // End of central directory: the last 0x06054b50 within the trailing comment's reach.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip central directory');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/') || (method !== 0 && method !== 8)) continue;
    files.set(name, () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + size);
      return method === 0 ? Buffer.from(raw) : inflateRawSync(raw);
    });
  }
  return files;
}

/** Crates (.crate) and npm packages (.tgz): gzip over ustar. Regular files only; GNU long names are honoured. */
export function readTarGz(buf: Buffer): Files {
  const tar = gunzipSync(buf);
  const files: Files = new Map();
  let p = 0;
  let longName: string | null = null;
  while (p + 512 <= tar.length) {
    const header = tar.subarray(p, p + 512);
    if (header.every((b) => b === 0)) break;
    const field = (o: number, l: number) => header.subarray(o, o + l).toString('utf8').replace(/\0.*$/s, '');
    const size = Number.parseInt(field(124, 12).trim() || '0', 8);
    const type = field(156, 1);
    const prefix = field(345, 155);
    let name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = null;
    const body = p + 512;
    if (type === 'L') longName = tar.subarray(body, body + size).toString('utf8').replace(/\0.*$/s, '');
    else if (type === '0' || type === '') {
      name = name.replace(/^\.\//, '');
      const data = tar.subarray(body, body + size);
      files.set(name, () => Buffer.from(data));
    }
    p = body + Math.ceil(size / 512) * 512;
  }
  return files;
}
