import type { Sym } from './store';

/**
 * Public API of one `.class` file, for jars fetched from Maven Central: they live on the host, where there may be no
 * JDK to run javap. Rows match parseJavap's (class / header / ctor / method / field), with erased types instead of
 * generics, which is enough to say whether a name exists and how many arguments it takes.
 */
export function parseClass(buf: Buffer, src: string): Sym[] {
  if (buf.length < 10 || buf.readUInt32BE(0) !== 0xcafebabe) return [];
  let p = 8;
  const n = buf.readUInt16BE(p);
  p += 2;
  const utf8: (string | undefined)[] = [];
  const classIdx: (number | undefined)[] = [];
  for (let i = 1; i < n; i++) {
    const tag = buf[p++];
    switch (tag) {
      case 1: {
        const len = buf.readUInt16BE(p);
        // Modified UTF-8; class and member names in practice are plain UTF-8.
        utf8[i] = buf.subarray(p + 2, p + 2 + len).toString('utf8');
        p += 2 + len;
        break;
      }
      case 7:
        classIdx[i] = buf.readUInt16BE(p);
        p += 2;
        break;
      case 8: case 16: case 19: case 20:
        p += 2;
        break;
      case 15:
        p += 3;
        break;
      case 3: case 4: case 9: case 10: case 11: case 12: case 17: case 18:
        p += 4;
        break;
      case 5: case 6:
        p += 8;
        i++;
        break;
      default:
        return []; // unknown tag: a newer class format; skip rather than misread
    }
  }
  const access = buf.readUInt16BE(p);
  const thisName = utf8[classIdx[buf.readUInt16BE(p + 2)] ?? 0];
  p += 6;
  p += 2 + 2 * buf.readUInt16BE(p); // interfaces
  if (!thisName || !(access & 0x0001) || thisName.includes('$')) return [];

  const fqcn = thisName.replaceAll('/', '.');
  const dot = fqcn.lastIndexOf('.');
  const pkg = dot > 0 ? fqcn.slice(0, dot) : '';
  const simple = fqcn.slice(dot + 1);
  const isInterface = Boolean(access & 0x0200);
  const kindWord = isInterface ? 'interface' : `${access & 0x0400 ? 'abstract ' : ''}${access & 0x0010 ? 'final ' : ''}class`;
  const syms: Sym[] = [
    { lang: 'java', pkg, name: simple, kind: 'class', sig: '', src },
    { lang: 'java', pkg: fqcn, name: simple, kind: 'header', sig: `${kindWord} ${fqcn}`, src },
  ];

  const members = (kind: 'field' | 'method') => {
    const count = buf.readUInt16BE(p);
    p += 2;
    for (let k = 0; k < count; k++) {
      const acc = buf.readUInt16BE(p);
      const name = utf8[buf.readUInt16BE(p + 2)] ?? '';
      const desc = utf8[buf.readUInt16BE(p + 4)] ?? '';
      p += 6;
      const attrs = buf.readUInt16BE(p);
      p += 2;
      for (let a = 0; a < attrs; a++) p += 6 + buf.readUInt32BE(p + 2);
      // Public, and not compiler-made (synthetic 0x1000, bridge 0x0040 on methods).
      if (!(acc & 0x0001) || acc & 0x1000 || (kind === 'method' && acc & 0x0040) || name === '<clinit>') continue;
      const mods = `${acc & 0x0008 ? 'static ' : ''}${kind === 'method' && acc & 0x0400 && !isInterface ? 'abstract ' : ''}`;
      if (kind === 'field') {
        syms.push({ lang: 'java', pkg: fqcn, name, kind: 'field', sig: `${mods}${javaType(desc, { i: 0 })} ${name}`, src });
        continue;
      }
      const { params, ret } = methodTypes(desc);
      if (name === '<init>') syms.push({ lang: 'java', pkg: fqcn, name: simple, kind: 'ctor', sig: `${fqcn}(${params.join(', ')})`, src });
      else syms.push({ lang: 'java', pkg: fqcn, name, kind: 'method', sig: `${mods}${ret} ${name}(${params.join(', ')})`, src });
    }
  };
  members('field');
  members('method');
  return syms;
}

const PRIMS: Record<string, string> = { B: 'byte', C: 'char', D: 'double', F: 'float', I: 'int', J: 'long', S: 'short', Z: 'boolean', V: 'void' };

/** `Ljava/lang/String;` → `String`, `[I` → `int[]`; java.lang and java.util.function dropped, as parseJavap does. */
function javaType(d: string, at: { i: number }): string {
  let dims = 0;
  while (d[at.i] === '[') {
    dims++;
    at.i++;
  }
  let t: string;
  if (d[at.i] === 'L') {
    const end = d.indexOf(';', at.i);
    t = d.slice(at.i + 1, end).replaceAll('/', '.').replaceAll('$', '.');
    at.i = end + 1;
  } else t = PRIMS[d[at.i++]] ?? '?';
  return t.replace(/^(java\.lang|java\.util\.function)\./, '') + '[]'.repeat(dims);
}

function methodTypes(desc: string): { params: string[]; ret: string } {
  const at = { i: 1 };
  const params: string[] = [];
  while (at.i < desc.length && desc[at.i] !== ')') params.push(javaType(desc, at));
  at.i++;
  return { params, ret: javaType(desc, at) };
}
