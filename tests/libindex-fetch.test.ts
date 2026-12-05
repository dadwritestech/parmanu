import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { readTarGz, readZip } from '../src/libindex/archive';
import { parseClass } from '../src/libindex/classfile';
import { declaredDeps, depForQuery, type Dep } from '../src/libindex/deps';
import { download, locate, MAX_BYTES, symbolsFrom, type Http } from '../src/libindex/fetch';
import { LibIndex } from '../src/libindex/index';
import { Store } from '../src/libindex/store';
import type { AskAnswer, AskTrigger } from '../src/signals/types';
import { lookupTool } from '../src/tools/lookup';
import type { ToolContext } from '../src/tools/types';

/**
 * `demo.Pair`, compiled by `javac --release 11` in the polyglot image from:
 *   public final class Pair<A, B> { public static final int SIZE = 2; public final A first; private int hidden;
 *     public Pair(A a, B b); public static <A, B, R> R zip(A a, B b, BiFunction<A, B, R> f);
 *     public List<String> names(String[] xs, long n); private void secret(); public class Inner {} }
 */
const PAIR_CLASS = Buffer.from('yv66vgAAADcALQoAAgADBwAEDAAFAAYBABBqYXZhL2xhbmcvT2JqZWN0AQAGPGluaXQ+AQADKClWCQAIAAkHAAoMAAsADAEACWRlbW8vUGFpcgEABWZpcnN0AQASTGphdmEvbGFuZy9PYmplY3Q7CwAOAA8HABAMABEAEgEAHWphdmEvdXRpbC9mdW5jdGlvbi9CaUZ1bmN0aW9uAQAFYXBwbHkBADgoTGphdmEvbGFuZy9PYmplY3Q7TGphdmEvbGFuZy9PYmplY3Q7KUxqYXZhL2xhbmcvT2JqZWN0OwEABFNJWkUBAAFJAQANQ29uc3RhbnRWYWx1ZQMAAAACAQAJU2lnbmF0dXJlAQADVEE7AQAGaGlkZGVuAQAnKExqYXZhL2xhbmcvT2JqZWN0O0xqYXZhL2xhbmcvT2JqZWN0OylWAQAEQ29kZQEAD0xpbmVOdW1iZXJUYWJsZQEACShUQTtUQjspVgEAA3ppcAEAVyhMamF2YS9sYW5nL09iamVjdDtMamF2YS9sYW5nL09iamVjdDtMamF2YS91dGlsL2Z1bmN0aW9uL0JpRnVuY3Rpb247KUxqYXZhL2xhbmcvT2JqZWN0OwEAczxBOkxqYXZhL2xhbmcvT2JqZWN0O0I6TGphdmEvbGFuZy9PYmplY3Q7UjpMamF2YS9sYW5nL09iamVjdDs+KFRBO1RCO0xqYXZhL3V0aWwvZnVuY3Rpb24vQmlGdW5jdGlvbjxUQTtUQjtUUjs+OylUUjsBAAVuYW1lcwEAJihbTGphdmEvbGFuZy9TdHJpbmc7SilMamF2YS91dGlsL0xpc3Q7AQA6KFtMamF2YS9sYW5nL1N0cmluZztKKUxqYXZhL3V0aWwvTGlzdDxMamF2YS9sYW5nL1N0cmluZzs+OwEABnNlY3JldAEAPDxBOkxqYXZhL2xhbmcvT2JqZWN0O0I6TGphdmEvbGFuZy9PYmplY3Q7PkxqYXZhL2xhbmcvT2JqZWN0OwEAClNvdXJjZUZpbGUBAAlQYWlyLmphdmEBAAtOZXN0TWVtYmVycwcAKgEAD2RlbW8vUGFpciRJbm5lcgEADElubmVyQ2xhc3NlcwEABUlubmVyADEACAACAAAAAwAZABMAFAABABUAAAACABYAEQALAAwAAQAXAAAAAgAYAAIAGQAUAAAABAABAAUAGgACABsAAAAiAAIAAwAAAAoqtwABKiu1AAexAAAAAQAcAAAABgABAAAACAAXAAAAAgAdAAkAHgAfAAIAGwAAACEAAwADAAAACSwqK7kADQMAsAAAAAEAHAAAAAYAAQAAAAkAFwAAAAIAIAABACEAIgACABsAAAAaAAEABAAAAAIBsAAAAAEAHAAAAAYAAQAAAAoAFwAAAAIAIwACACQABgABABsAAAAZAAAAAQAAAAGxAAAAAQAcAAAABgABAAAACwAEABcAAAACACUAJgAAAAIAJwAoAAAABAABACkAKwAAAAoAAQApAAgALAAB', 'base64');

/** A minimal zip writer: stored or deflated entries, central directory, end record. */
function zip(entries: Record<string, Buffer | string>, deflate = true): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let off = 0;
  for (const [name, body] of Object.entries(entries)) {
    const raw = Buffer.from(body);
    const data = deflate ? deflateRawSync(raw) : raw;
    const n = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(deflate ? 8 : 0, 10);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(off, 42);
    locals.push(lh, n, data);
    central.push(ch, n);
    off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** A minimal ustar + gzip writer; names over 100 bytes get a GNU long-name entry. */
function tgz(entries: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  const header = (name: string, size: number, type: string) => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0);
    h.write(size.toString(8).padStart(11, '0'), 124);
    h.write(type, 156);
    h.write('ustar', 257);
    return h;
  };
  const body = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
  for (const [name, text] of Object.entries(entries)) {
    if (name.length > 100) {
      const ln = Buffer.from(name + '\0');
      blocks.push(header('././@LongLink', ln.length, 'L'), body(ln));
    }
    const b = Buffer.from(text);
    blocks.push(header(name, b.length, '0'), body(b));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const files = (m: Record<string, string>) => new Map(Object.entries(m).map(([k, v]) => [k, () => Buffer.from(v)]));

describe('archives', () => {
  test('zip: deflated and stored entries, directories skipped', () => {
    for (const deflate of [true, false]) {
      const f = readZip(zip({ 'a/': '', 'a/b.txt': 'hello', 'c.bin': Buffer.from([1, 2, 3]) }, deflate));
      expect([...f.keys()]).toEqual(['a/b.txt', 'c.bin']);
      expect(f.get('a/b.txt')!().toString()).toBe('hello');
      expect([...f.get('c.bin')!()]).toEqual([1, 2, 3]);
    }
    expect(() => readZip(Buffer.from('not a zip at all, just some text'))).toThrow('not a zip');
  });

  test('tar.gz: regular files and GNU long names', () => {
    const long = `pkg-1.0/${'d/'.repeat(60)}x.rs`;
    const f = readTarGz(tgz({ 'pkg-1.0/src/lib.rs': 'pub fn a() {}', [long]: 'fn b() {}' }));
    expect(f.get('pkg-1.0/src/lib.rs')!().toString()).toBe('pub fn a() {}');
    expect(f.get(long)!().toString()).toBe('fn b() {}');
  });
});

describe('class files', () => {
  test('public API of a compiled class, erased types, no private or synthetic members', () => {
    const rows = parseClass(PAIR_CLASS, 'web:x');
    const sigs = rows.map((r) => `${r.kind} ${r.pkg} ${r.name} | ${r.sig}`);
    expect(sigs).toContain('class demo Pair | ');
    expect(sigs).toContain('header demo.Pair Pair | final class demo.Pair');
    expect(sigs).toContain('ctor demo.Pair Pair | demo.Pair(Object, Object)');
    expect(sigs).toContain('method demo.Pair zip | static Object zip(Object, Object, BiFunction)');
    expect(sigs).toContain('method demo.Pair names | java.util.List names(String[], long)');
    expect(sigs).toContain('field demo.Pair SIZE | static int SIZE');
    expect(sigs).toContain('field demo.Pair first | Object first');
    expect(rows.some((r) => r.name === 'secret' || r.name === 'hidden' || r.name === '<clinit>')).toBe(false);
    expect(parseClass(Buffer.from('nope'), 'x')).toEqual([]);
  });
});

describe('declared dependencies', () => {
  const repo = (m: Record<string, string>) => {
    const d = mkdtempSync(join(tmpdir(), 'deps-'));
    for (const [f, s] of Object.entries(m)) writeFileSync(join(d, f), s);
    return d;
  };

  test('every manifest kind', () => {
    const d = repo({
      'build.gradle': "dependencies {\n  implementation 'io.reactivex.rxjava2:rxjava:2.2.12'\n  testImplementation platform(\"org.junit:junit-bom:5.10.0\")\n  testImplementation \"org.junit.jupiter:junit-jupiter\"\n  testImplementation group: 'junit', name: 'junit', version: '4.13'\n}",
      'pom.xml': '<dependency><groupId>com.google.guava</groupId><artifactId>guava</artifactId><version>${v}</version></dependency>',
      'Cargo.toml': '[package]\nname = "x"\n[dependencies]\nrand = "0.8"\nserde = { version = "1.0", features = ["derive"] }\n[dev-dependencies]\nproptest = "1"\n',
      'package.json': JSON.stringify({ dependencies: { lodash: '^4.17.21' }, devDependencies: { '@types/node': '20.1.0' } }),
      'requirements.txt': 'requests==2.31.0\nnumpy>=1.0  # math\n# comment\n',
      'pyproject.toml': '[project]\ndependencies = [\n  "attrs==23.1.0",\n  "click[extra]>=8",\n]\n',
      'go.mod': 'module x\n\nrequire github.com/pkg/errors v0.9.1\nrequire (\n\tgolang.org/x/text v0.14.0\n)\n',
    });
    const got = declaredDeps(d).map((x) => `${x.lang} ${x.name} ${x.version ?? '-'}`);
    expect(got).toEqual([
      'java io.reactivex.rxjava2:rxjava 2.2.12',
      'java org.junit.jupiter:junit-jupiter -',
      'java junit:junit 4.13',
      'java com.google.guava:guava -',
      'rust rand 0.8',
      'rust serde 1.0',
      'rust proptest 1',
      'javascript lodash ^4.17.21',
      'javascript @types/node 20.1.0',
      'python requests 2.31.0',
      'python numpy -',
      'python attrs 23.1.0',
      'python click -',
      'go github.com/pkg/errors v0.9.1',
      'go golang.org/x/text v0.14.0',
    ]);
  });

  test('a query maps to the dependency sharing its words', () => {
    const deps: Dep[] = [
      { lang: 'java', name: 'io.reactivex.rxjava2:rxjava' },
      { lang: 'java', name: 'com.google.guava:guava' },
      { lang: 'go', name: 'github.com/pkg/errors' },
    ];
    expect(depForQuery(deps, 'com.google.common.collect.ImmutableList')?.name).toBe('com.google.guava:guava');
    expect(depForQuery(deps, 'io.reactivex.functions.Function2')?.name).toBe('io.reactivex.rxjava2:rxjava');
    expect(depForQuery(deps, 'errors.Wrapf', 'go')?.name).toBe('github.com/pkg/errors');
    expect(depForQuery(deps, 'java.util.ArrayList')).toBeNull();
  });
});

/** A registry that serves fixed bodies by URL and records what was asked. */
function fakeHttp(routes: Record<string, string | Buffer | object>, calls: string[] = []): Http {
  return async (url) => {
    calls.push(url);
    const r = routes[url];
    if (r === undefined) return new Response('not found', { status: 404 });
    const body = typeof r === 'string' || Buffer.isBuffer(r) ? r : JSON.stringify(r);
    return new Response(body, { status: 200 });
  };
}

describe('registry locations', () => {
  const sig = new AbortController().signal;

  test('exact versions go straight to the file; ranges ask the registry', async () => {
    const http = fakeHttp({
      'https://repo1.maven.org/maven2/com/google/guava/guava/maven-metadata.xml':
        '<metadata><versioning><latest>33.0-SNAPSHOT</latest><release>32.1.3-jre</release></versioning></metadata>',
      'https://crates.io/api/v1/crates/rand': { crate: { max_stable_version: '0.8.5' } },
      'https://registry.npmjs.org/@types%2Fnode/latest': { version: '20.9.0', dist: { tarball: 'https://registry.npmjs.org/@types/node/-/node-20.9.0.tgz' } },
      'https://pypi.org/pypi/requests/2.31.0/json': {
        info: { version: '2.31.0' },
        urls: [
          { packagetype: 'sdist', url: 'https://f/requests-2.31.0.tar.gz', filename: 'requests-2.31.0.tar.gz' },
          { packagetype: 'bdist_wheel', url: 'https://f/requests-2.31.0-py3-none-any.whl', filename: 'requests-2.31.0-py3-none-any.whl' },
        ],
      },
    });
    expect(await locate({ lang: 'java', name: 'io.reactivex.rxjava2:rxjava', version: '2.2.12' }, http, sig)).toEqual({
      url: 'https://repo1.maven.org/maven2/io/reactivex/rxjava2/rxjava/2.2.12/rxjava-2.2.12.jar',
      format: 'zip',
      version: '2.2.12',
    });
    expect((await locate({ lang: 'java', name: 'com.google.guava:guava' }, http, sig)).url).toBe(
      'https://repo1.maven.org/maven2/com/google/guava/guava/32.1.3-jre/guava-32.1.3-jre.jar',
    );
    expect((await locate({ lang: 'rust', name: 'rand', version: '0.8' }, http, sig)).url).toBe('https://static.crates.io/crates/rand/rand-0.8.5.crate');
    expect((await locate({ lang: 'rust', name: 'serde', version: '=1.0.190' }, http, sig)).url).toBe('https://static.crates.io/crates/serde/serde-1.0.190.crate');
    expect(await locate({ lang: 'javascript', name: '@types/node', version: '^20' }, http, sig)).toEqual({
      url: 'https://registry.npmjs.org/@types/node/-/node-20.9.0.tgz',
      format: 'tgz',
      version: '20.9.0',
    });
    expect((await locate({ lang: 'python', name: 'requests', version: '2.31.0' }, http, sig)).url).toBe('https://f/requests-2.31.0-py3-none-any.whl');
    expect((await locate({ lang: 'go', name: 'github.com/BurntSushi/toml', version: 'v1.3.2' }, http, sig)).url).toBe(
      'https://proxy.golang.org/github.com/!burnt!sushi/toml/@v/v1.3.2.zip',
    );
    await expect(locate({ lang: 'rust', name: 'nosuch' }, http, sig)).rejects.toThrow('HTTP 404');
  });

  test('downloads over the cap are refused, not truncated', async () => {
    const big: Http = async () => new Response(new Uint8Array(1024), { headers: { 'content-length': String(MAX_BYTES + 1) } });
    await expect(download('https://x/big.jar', big, new AbortController().signal)).rejects.toThrow('cap');
    const streamed: Http = async () =>
      new Response(
        new ReadableStream({
          pull(c) {
            c.enqueue(new Uint8Array(8 * 1024 * 1024));
          },
        }),
      );
    await expect(download('https://x/stream.jar', streamed, new AbortController().signal)).rejects.toThrow('cap');
  });
});

describe('listings from fetched packages', () => {
  test('rust crate source: items under crate::module::Type', () => {
    const { syms, containers } = symbolsFrom(
      { lang: 'rust', name: 'tiny' },
      files({
        'tiny-0.1.0/Cargo.toml': '',
        'tiny-0.1.0/src/lib.rs': 'pub mod shapes;\npub fn make() -> u8 { 1 }\n',
        'tiny-0.1.0/src/shapes.rs': 'pub struct Square;\nimpl Square {\n    pub fn area(&self) -> u32 { 0 }\n}\n',
      }),
      'web:u',
    );
    const names = syms.map((s) => `${s.pkg} ${s.name}`);
    expect(names).toContain('(crates) tiny');
    expect(names).toContain('tiny make');
    // As in the warm: methods under crate::Type, the module path in the item's signature.
    expect(names).toContain('tiny::Square area');
    expect(syms.find((s) => s.name === 'Square')?.sig).toStartWith('tiny::shapes — ');
    expect(containers).toContain('tiny::Square');
    expect(syms.every((s) => s.src === 'web:u')).toBe(true);
  });

  test('npm package: .d.ts exports', () => {
    const { syms } = symbolsFrom(
      { lang: 'javascript', name: 'left-pad' },
      files({
        'package/index.d.ts': 'export declare function leftPad(s: string, n: number): string;\nexport interface Opts {\n}\nexport { a as b, c };\n',
        'package/index.js': 'exports.ignored = 1',
      }),
      'web:u',
    );
    expect(syms.map((s) => `${s.pkg} ${s.name} ${s.kind}`).sort()).toEqual([
      '(packages) left-pad package',
      'left-pad Opts interface',
      'left-pad b export',
      'left-pad c export',
      'left-pad leftPad function',
    ]);
  });

  test('python wheel: modules, functions, classes and public methods', () => {
    const { syms } = symbolsFrom(
      { lang: 'python', name: 'tinypkg' },
      files({
        'tinypkg/__init__.py': 'VERSION = "1"\ndef hello(name):\n    pass\ndef _private():\n    pass\n',
        'tinypkg/shapes.py':
          'class Square:\n    def __init__(self, n):\n        pass\n    def area(self):\n        pass\n    def _hidden(self):\n        pass\ndef free():\n    pass\n',
        'tinypkg-1.0.dist-info/METADATA': '',
        'tests/test_x.py': 'def test_a():\n    pass\n',
      }),
      'web:u',
    );
    const names = syms.map((s) => `${s.pkg} ${s.name}`);
    expect(names).toEqual(
      expect.arrayContaining([
        '(modules) tinypkg',
        '(modules) tinypkg.shapes',
        'tinypkg hello',
        'tinypkg VERSION',
        'tinypkg.shapes Square',
        'tinypkg.shapes.Square area',
        'tinypkg.shapes.Square __init__',
        'tinypkg.shapes free',
      ]),
    );
    expect(names.some((n) => /_private|_hidden|test_a/.test(n))).toBe(false);
  });

  test('go module zip: exported funcs, types and methods per package', () => {
    const { syms } = symbolsFrom(
      { lang: 'go', name: 'example.com/tiny' },
      files({
        'example.com/tiny@v1.0.0/tiny.go': 'package tiny\nfunc New() *T {\n}\ntype T struct {\n}\nfunc (t *T) Run(n int) error {\n}\nfunc helper() {}\n',
        'example.com/tiny@v1.0.0/sub/sub.go': 'package sub\nfunc Do() {}\n',
        'example.com/tiny@v1.0.0/tiny_test.go': 'package tiny\nfunc TestX() {}\n',
        'example.com/tiny@v1.0.0/internal/x.go': 'package x\nfunc Hidden() {}\n',
      }),
      'web:u',
    );
    const names = syms.map((s) => `${s.pkg} ${s.name}`);
    expect(names).toEqual(
      expect.arrayContaining(['(packages) example.com/tiny', 'example.com/tiny New', 'example.com/tiny T', 'example.com/tiny.T Run', 'example.com/tiny/sub Do']),
    );
    expect(names.some((n) => /helper|TestX|Hidden/.test(n))).toBe(false);
  });
});

describe('fetching with consent', () => {
  const JAR_URL = 'https://repo1.maven.org/maven2/com/example/demo/1.0/demo-1.0.jar';
  const YES: AskAnswer = { text: 'Yes, fetch it', choice: 'Yes, fetch it', auto: false };
  const NO: AskAnswer = { text: 'No', choice: 'No', auto: false };

  function setup(store = new Store(':memory:')) {
    const root = mkdtempSync(join(tmpdir(), 'fetch-'));
    writeFileSync(join(root, 'build.gradle'), "dependencies {\n  implementation 'com.example:demo:1.0'\n}\n");
    const lib = new LibIndex(store, async () => ({ code: 1, output: '', timedOut: false }), ['java'], undefined, root);
    const calls: string[] = [];
    lib.http = fakeHttp({ [JAR_URL]: zip({ 'META-INF/MANIFEST.MF': '', 'demo/Pair.class': PAIR_CLASS }) }, calls);
    const asked: AskTrigger[] = [];
    const ctx = (answer: AskAnswer) =>
      ({
        root,
        lib,
        ledger: { append() {} },
        edits: [],
        shellTimeoutMs: 1000,
        approveDestructive: async () => false,
        ask: async (t: AskTrigger) => {
          asked.push(t);
          return answer;
        },
      }) as unknown as ToolContext;
    return { lib, calls, asked, ctx, store };
  }

  test('a yes fetches the declared dependency and the lookup is answered from it', async () => {
    const s = setup();
    const out = await lookupTool.run({ query: 'demo.Pair.zipp' }, s.ctx(YES));
    expect(s.asked.map((a) => [a.kind, a.default, a.options])).toEqual([['fetch_docs', 'No', ['No', 'Yes, fetch it']]]);
    expect(s.asked[0].summary).toContain('com.example:demo 1.0');
    expect(s.calls).toEqual([JAR_URL]);
    expect(out).toContain('Fetched com.example:demo 1.0');
    expect(out).toContain('zip');
    // Now in the index: found without asking again.
    const again = await lookupTool.run({ query: 'demo.Pair.zip' }, s.ctx(NO));
    expect(again).toContain('static Object zip(Object, Object, BiFunction)');
    expect(s.asked.length).toBe(1);
  });

  test('a headless (automatic) answer never touches the network and is not remembered', async () => {
    const s = setup();
    await lookupTool.run({ query: 'demo.Pair.zipp' }, s.ctx({ text: 'No', auto: true }));
    expect(s.asked.length).toBe(1);
    expect(s.calls).toEqual([]);
    expect(s.store.declinedDep('java:com.example:demo')).toBe(false);
    // Asked once per run.
    await lookupTool.run({ query: 'demo.Pair.other' }, s.ctx({ text: 'No', auto: true }));
    expect(s.asked.length).toBe(1);
  });

  test("a person's no is remembered for the environment", async () => {
    const s = setup();
    await lookupTool.run({ query: 'demo.Pair.zipp' }, s.ctx(NO));
    expect(s.calls).toEqual([]);
    expect(s.store.declinedDep('java:com.example:demo')).toBe(true);
    const next = setup(s.store);
    await lookupTool.run({ query: 'demo.Pair.zipp' }, next.ctx(YES));
    expect(next.asked.length).toBe(0);
  });

  test('a failed fetch is reported, not thrown', async () => {
    const s = setup();
    s.lib.http = fakeHttp({});
    const out = await lookupTool.run({ query: 'demo.Pair.zipp' }, s.ctx(YES));
    expect(out).toContain('Fetching com.example:demo failed:');
    expect(out).toContain('HTTP 404');
  });

  test('an installed dependency is not offered', async () => {
    const s = setup();
    s.store.add([{ lang: 'java', pkg: 'demo', name: 'Pair', kind: 'class', sig: '', src: '/root/.m2/repository/com/example/demo/1.0/demo-1.0.jar' }]);
    await lookupTool.run({ query: 'demo.Pair.zipp' }, s.ctx(YES));
    expect(s.asked.length).toBe(0);
  });
});
