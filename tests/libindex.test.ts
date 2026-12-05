import { describe, expect, test } from 'bun:test';
import { parseGoDoc, parseJavap, parseRustGrep, parseTsv } from '../src/libindex/extract';
import { enrich, findMisses } from '../src/libindex/hints';
import { formatFinding, LibIndex, type Runner } from '../src/libindex/index';
import { nearest } from '../src/libindex/rank';
import { rustStd } from '../src/libindex/rust-std';
import { Store } from '../src/libindex/store';

const JAR = '/root/.gradle/caches/modules-2/files-2.1/io.reactivex.rxjava2/rxjava/2.2.12/abc/rxjava-2.2.12.jar';

const WARM_JAVA = ['Function', 'BiFunction', 'Function3', 'Function4', 'Consumer', 'BiConsumer', 'Predicate', 'BiPredicate']
  .map((n) => `class\tio.reactivex.functions\t${n}\t\t${JAR}`)
  .concat([`class\tio.reactivex\tObservable\t\t${JAR}`, 'class\tjava.util\tArrayList\t\tjdk', 'class\tjava.util.function\tBiFunction\t\tjdk'])
  .join('\n');

const JAVAP_BIFUNCTION = `Compiled from "BiFunction.java"
public interface io.reactivex.functions.BiFunction<T1, T2, R> {
  public abstract R apply(T1, T2) throws java.lang.Exception;
}`;

const JAVAP_OBSERVABLE = `Compiled from "Observable.java"
public abstract class io.reactivex.Observable<T> implements io.reactivex.ObservableSource<T> {
  public io.reactivex.Observable();
  public static <T1, T2, R> io.reactivex.Observable<R> combineLatest(io.reactivex.ObservableSource<? extends T1>, io.reactivex.ObservableSource<? extends T2>, io.reactivex.functions.BiFunction<? super T1, ? super T2, ? extends R>);
  public static <T, R> io.reactivex.Observable<R> combineLatest(java.lang.Iterable<? extends io.reactivex.ObservableSource<? extends T>>, io.reactivex.functions.Function<? super java.lang.Object[], ? extends R>);
  public final io.reactivex.Observable<T> filter(io.reactivex.functions.Predicate<? super T>);
}`;

const HANGMAN_JAVAC = `> Task :compileJava FAILED
/work/src/main/java/Hangman.java:3: error: cannot find symbol
import io.reactivex.functions.Function2;
                             ^
  symbol:   class Function2
  location: package io.reactivex.functions
1 error`;

function fakeIndex(langs = ['java'], calls: string[] = []) {
  const run: Runner = async (script) => {
    calls.push(script);
    if (!script.startsWith('javap') && script.includes('modules-2')) return { code: 0, output: WARM_JAVA, timedOut: false };
    if (script.includes("'io.reactivex.functions.BiFunction'")) return { code: 0, output: JAVAP_BIFUNCTION, timedOut: false };
    if (script.includes("'io.reactivex.Observable'")) return { code: 0, output: JAVAP_OBSERVABLE, timedOut: false };
    return { code: 1, output: '', timedOut: false };
  };
  return new LibIndex(new Store(':memory:'), run, langs);
}

describe('rank', () => {
  test('Function2 suggests BiFunction first, then Function3', () => {
    const got = nearest('Function2', ['Function', 'BiFunction', 'Function3', 'Function4', 'Consumer', 'BiConsumer']);
    expect(got[0]).toBe('BiFunction');
    expect(got.slice(1, 3)).toContain('Function3');
    expect(got).not.toContain('Consumer');
  });
  test('a typo finds the real name', () => {
    expect(nearest('thread_rngg', ['thread_rng', 'random', 'Rng'])[0]).toBe('thread_rng');
    expect(nearest('combineLatst', ['combineLatest', 'combineLatestDelayError', 'concat'])[0]).toBe('combineLatest');
  });
});

describe('parsers', () => {
  test('javap: header, ctor, overloads', () => {
    const s = parseJavap(JAVAP_OBSERVABLE, 'io.reactivex.Observable', JAR);
    expect(s.find((x) => x.kind === 'header')?.sig).toBe('abstract class io.reactivex.Observable<T>');
    expect(s.filter((x) => x.name === 'combineLatest')).toHaveLength(2);
    expect(s.find((x) => x.kind === 'ctor')?.name).toBe('Observable');
  });
  test('rust grep: items, methods under their type, macros', () => {
    const out = [
      '@crate\trand-0.8.5',
      'src/rngs/thread.rs:80:pub fn thread_rng() -> ThreadRng {',
      'src/rngs/thread.rs:60:pub struct ThreadRng {',
      'src/rngs/thread.rs:90:impl RngCore for ThreadRng {',
      'src/rngs/thread.rs:92:    fn next_u32(&mut self) -> u32 {',
      'src/lib.rs:10:macro_rules! log {',
    ].join('\n');
    const s = parseRustGrep(out);
    expect(s.find((x) => x.name === 'thread_rng')).toMatchObject({ pkg: 'rand', kind: 'fn' });
    expect(s.find((x) => x.name === 'thread_rng')?.sig).toStartWith('rand::rngs::thread — pub fn thread_rng() -> ThreadRng');
    expect(s.find((x) => x.name === 'next_u32')).toMatchObject({ pkg: 'rand::ThreadRng', kind: 'method' });
    expect(s.find((x) => x.name === 'log!')?.kind).toBe('macro');
    expect(s.find((x) => x.kind === 'crate')?.name).toBe('rand');
  });
  test('go doc -short', () => {
    const s = parseGoDoc('func Fields(s string) []string\ntype Builder struct{ ... }\nfunc (b *Builder) WriteString(s string) (int, error)', 'strings');
    expect(s.map((x) => `${x.kind}:${x.name}`)).toEqual(['func:Fields', 'type:Builder', 'method:WriteString']);
  });
  test('tsv protocol skips junk lines', () => {
    expect(parseTsv('python', 'module\t(modules)\tos\t\tpython\nnoise\n')).toHaveLength(1);
  });
});

describe('findMisses', () => {
  test('javac missing class in a package', () => {
    expect(findMisses(HANGMAN_JAVAC)).toEqual([
      expect.objectContaining({ lang: 'java', container: 'io.reactivex.functions', name: 'Function2' }),
    ]);
  });
  test('javac no suitable method names the owner class', () => {
    const out = `Hangman.java:20: error: no suitable method found for combineLatest(Observable<String>,Observable<Output>,(a,b)->{ })
        return Observable.combineLatest(
                         ^
    method Observable.<T1,T2,R>combineLatest(ObservableSource<? extends T1>,ObservableSource<? extends T2>,BiFunction<? super T1,? super T2,? extends R>) is not applicable`;
    expect(findMisses(out)[0]).toMatchObject({ lang: 'java', type: 'Observable', name: 'combineLatest', overloads: true });
  });
  test('javac method on a variable of a type', () => {
    const out = `A.java:9: error: cannot find symbol
        obs.combineLatst(x);
           ^
  symbol:   method combineLatst(int)
  location: variable obs of type Observable<String>`;
    expect(findMisses(out)[0]).toMatchObject({ type: 'Observable', name: 'combineLatst' });
  });
  test('rust, go, python, js, c++', () => {
    const out = [
      'error[E0432]: unresolved import `rand::thread_rngg`',
      'error[E0599]: no method named `push_bak` found for struct `Vec<i32>` in the current scope',
      'error[E0433]: failed to resolve: use of undeclared crate or module `randd`',
      './bowling.go:5:2: undefined: strings.Builderr',
      "./x.go:10:4: b.WriteStrin undefined (type strings.Builder has no field or method WriteStrin, but does have method WriteString)",
      "ModuleNotFoundError: No module named 'numpyy'",
      "ImportError: cannot import name 'OrderedDic' from 'collections' (/usr/lib/python3.10/collections/__init__.py)",
      "AttributeError: 'str' object has no attribute 'startwith'",
      "Error: Cannot find module 'lodashh'",
      'TypeError: Math.sumx is not a function',
      "x.cpp:3:10: error: 'vectr' is not a member of 'std'",
      'x.cpp:1:10: fatal error: optionl: No such file or directory',
    ].join('\n');
    const m = findMisses(out).map((x) => `${x.lang}|${x.container ?? x.type ?? x.path}|${x.name}`);
    expect(m).toEqual([
      'rust|rand::thread_rngg|thread_rngg',
      'rust|Vec|push_bak',
      'rust|(crates)|randd',
      'go|strings|Builderr',
      'go|strings.Builder|WriteStrin',
      'python|(modules)|numpyy',
      'python|collections|OrderedDic',
      'python|builtins.str|startwith',
      'javascript|(packages)|lodashh',
      'javascript|Math|sumx',
      'cpp|std|vectr',
      'cpp|(headers)|optionl',
    ]);
  });
});

describe('LibIndex + enrich', () => {
  test('hangman: Function2 is reported missing with BiFunction and its signature first', async () => {
    const lib = fakeIndex();
    await lib.warm();
    const out = await enrich(HANGMAN_JAVAC, lib);
    expect(out.startsWith(HANGMAN_JAVAC)).toBe(true);
    expect(out).toContain('`Function2` does not exist in io.reactivex.functions (rxjava-2.2.12.jar)');
    const after = out.slice(out.indexOf('Closest names there:'));
    expect(after.split('\n')[1]).toContain('BiFunction — interface io.reactivex.functions.BiFunction<T1, T2, R>; abstract R apply(T1, T2)');
    expect(after).toContain('Function3');
  });

  test('enrich adds nothing when the name exists, or with no index', async () => {
    const lib = fakeIndex();
    await lib.warm();
    const ok = HANGMAN_JAVAC.replace(/Function2/g, 'BiFunction');
    expect(await enrich(ok, lib)).toBe(ok);
    expect(await enrich(HANGMAN_JAVAC, undefined)).toBe(HANGMAN_JAVAC);
    const empty = new LibIndex(new Store(':memory:'), async () => ({ code: 1, output: '', timedOut: false }), ['java']);
    await empty.warm();
    expect(await enrich(HANGMAN_JAVAC, empty)).toBe(HANGMAN_JAVAC);
  });

  test('no suitable method lists the real overloads', async () => {
    const lib = fakeIndex();
    await lib.warm();
    const out = await enrich(`A.java:20: error: no suitable method found for combineLatest(int)
    method Observable.<T1,T2,R>combineLatest(ObservableSource<? extends T1>) is not applicable`, lib);
    expect(out).toContain('`combineLatest` exists in io.reactivex.Observable but no overload matched');
    expect(out).toContain('combineLatest(io.reactivex.ObservableSource<? extends T1>, io.reactivex.ObservableSource<? extends T2>');
  });

  test('an unqualified class gets its import', async () => {
    const lib = fakeIndex();
    await lib.warm();
    const out = await enrich(`A.java:5: error: cannot find symbol
  symbol:   class ArrayList
  location: class A`, lib);
    expect(out).toContain('add `import java.util.ArrayList;`');
  });

  test('lookup: a class path, a package, a missing member, free text', async () => {
    const calls: string[] = [];
    const lib = fakeIndex(['java'], calls);
    await lib.warm();
    expect(await lib.lookup('io.reactivex.functions.Function2')).toContain('does not exist in io.reactivex.functions');
    expect(await lib.lookup('io.reactivex.functions')).toContain('io.reactivex.functions.BiFunction');
    const obs = await lib.lookup('io.reactivex.Observable.combineLatest');
    expect(obs).toContain('`combineLatest` exists in io.reactivex.Observable');
    expect(await lib.lookup('io.reactivex.Observable.combineLatst')).toContain('Closest names there:\n  combineLatest');
    expect(await lib.lookup('combine latest observable')).toContain('combineLatest');
    // javap ran once for Observable however many lookups touched it.
    expect(calls.filter((c) => c.includes("'io.reactivex.Observable'"))).toHaveLength(1);
  });

  test('a name that never loaded is unknown, not missing', async () => {
    const lib = fakeIndex();
    await lib.warm();
    const f = await lib.check('java', 'com.nowhere', 'Thing');
    expect(f.status).toBe('unknown');
    expect(formatFinding(f)).toBe('');
  });

  test('unsafe names never reach a script', async () => {
    const calls: string[] = [];
    const lib = fakeIndex(['java'], calls);
    await lib.warm();
    await lib.lookup("io.reactivex.X'; rm -rf / #");
    expect(calls.some((c) => c.includes('rm -rf'))).toBe(false);
  });

  test('the store persists warm state across instances', async () => {
    const dir = `${process.env.TEMP ?? '/tmp'}/libidx-${Date.now()}`;
    const path = `${dir}/s.sqlite`;
    const calls: string[] = [];
    const run: Runner = async (s) => (calls.push(s), { code: 0, output: WARM_JAVA, timedOut: false });
    const one = new LibIndex(new Store(path), run, ['java']);
    await one.warm();
    one.close();
    const two = new LibIndex(new Store(path), run, ['java']);
    await two.warm();
    expect(calls).toHaveLength(1);
    expect(two.isWarm('java')).toBe(true);
    two.close();
  });
});

describe('resolution across languages', () => {
  const sym = (lang: string, pkg: string, name: string, kind = 'fn') => ({ lang, pkg, name, kind, sig: name, src: 'x' });
  function seeded(langs: string[]) {
    const store = new Store(':memory:');
    store.add([
      sym('go', '(packages)', 'os', 'package'),
      sym('go', 'os', 'Open'),
      sym('go', 'os', 'Getenv'),
      sym('python', '(modules)', 'os', 'module'),
      sym('python', 'os', 'path', 'module'),
      sym('python', 'os', 'getenv'),
      sym('python', 'os.path', 'join'),
      sym('python', 'os.path', 'exists'),
      sym('rust', 'syn::Vec', 'parse'),
      ...rustStd(),
    ]);
    for (const [l, p] of [['go', 'os'], ['python', 'os'], ['python', 'os.path'], ['rust', 'syn::Vec']]) store.markLoaded(l, p);
    for (const l of ['go', 'python', 'rust']) store.set(`warm:${l}`, '1');
    const run: Runner = async () => ({ code: 0, output: '', timedOut: false });
    return new LibIndex(store, run, langs);
  }

  test('the language whose container holds the whole path wins, not the first one tried', async () => {
    const lib = seeded(['go', 'python']);
    const out = await lib.lookup('os.path.joinn');
    expect(out).toContain('does not exist in os.path');
    expect(out).toContain('join');
    expect(out).not.toContain('`path` does not exist in os');
  });

  test('a type-first path finds the std container before a crate re-export', async () => {
    const lib = seeded(['rust']);
    const out = await lib.lookup('Vec::pushh');
    expect(out).toContain('does not exist in std::vec::Vec');
    expect(out).toContain('push');
    expect(await lib.lookup('HashMap::entri')).toContain('entry');
  });

  test('`::` paths are never judged by Python or Go', async () => {
    const lib = seeded(['go', 'python', 'rust']);
    expect(await lib.lookup('os::path')).not.toContain('os.path');
  });
});

describe('rust grep pattern', () => {
  test('runs under grep -E and finds items, impls and methods', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { runShell } = await import('../src/tools/shell');
    const { rust } = await import('../src/libindex/extract');
    const root = mkdtempSync(join(tmpdir(), 'rg-'));
    const crate = join(root, 'registry', 'src', 'index', 'demo-1.0.0');
    mkdirSync(join(crate, 'src'), { recursive: true });
    writeFileSync(
      join(crate, 'src', 'lib.rs'),
      'pub struct Thing;\nimpl Thing {\n    pub fn make() -> Thing { Thing }\n}\npub(crate) fn hidden() {}\npub fn thread_rng() {}\n',
    );
    // The script uses $CARGO_HOME/registry/src/*/*/; point it at the fake registry and skip rustc.
    const script = rust.warm().replace('${CARGO_HOME:-$HOME/.cargo}', root.replaceAll('\\', '/'));
    const r = await runShell(script, root, 20_000, { exec: '' });
    const syms = rust.parse!(r.output);
    const names = syms.filter((s) => s.src !== 'std').map((s) => `${s.pkg}:${s.name}`);
    expect(names).toContain('demo:Thing');
    expect(names).toContain('demo::Thing:make');
    expect(names).toContain('demo:thread_rng');
  });
});

describe('filesystem-wide search guard', () => {
  test('catches find /, locate, grep -r over /, ls -R ~', async () => {
    const { searchesWholeFilesystem } = await import('../src/tools/bash');
    for (const c of ["find / -name 'rxjava*.jar'", 'cd x && find ~ -name a', 'locate rxjava', 'grep -rn Function2 /', 'sudo find $HOME -type f', 'ls -lR /'])
      expect(searchesWholeFilesystem(c)).toBe(true);
    for (const c of ['find . -name x', 'find src -name "*.java"', 'grep -rn x src/', 'ls -la /', 'grep x /etc/hosts'])
      expect(searchesWholeFilesystem(c)).toBe(false);
  });

  test('the refusal names lookup only when the index is on', async () => {
    const { fsSearchRefusal } = await import('../src/tools/bash');
    expect(fsSearchRefusal(true)).toContain('lookup');
    expect(fsSearchRefusal(false)).not.toContain('lookup');
  });
});

test('closing while a warm is in flight does not throw', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const run: Runner = async () => (await gate, { code: 0, output: WARM_JAVA, timedOut: false });
  const lib = new LibIndex(new Store(':memory:'), run, ['java', 'go']);
  const warming = lib.warm();
  lib.close();
  release();
  await warming;
});
