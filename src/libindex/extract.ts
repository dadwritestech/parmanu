import { rustStd } from './rust-std';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Sym } from './store';

/**
 * Per-language extractors. Each is a bash script run where the dependencies live (the sandbox image in an eval, the
 * host otherwise) that prints one symbol per line as `kind<TAB>pkg<TAB>name<TAB>sig<TAB>src`. Scripts only read: they
 * list jar entries, run javap / go doc / python introspection, and grep sources.
 *
 * `warm` lists names cheaply (packages, classes, modules). `members(pkg)` reads one package's or class's members the
 * first time something asks for them.
 */
export interface Extractor {
  lang: string;
  /** Whether a repository uses this language (decides what gets warmed). */
  detect(root: string): boolean;
  warm(): string;
  /** A script listing `pkg`'s members, or null when this language indexes everything up front. */
  members?(pkg: string, src: string | null): string | null;
  /** Turns a script's output into symbols; the default reads the TSV protocol. */
  parse?(out: string, pkg?: string, src?: string | null): Sym[];
}

/** Only these characters may reach a script, and only inside single quotes. */
export const SAFE_ARG = /^[A-Za-z0-9_.:/@$+-]{1,200}$/;
const q = (s: string) => {
  if (!SAFE_ARG.test(s)) throw new Error(`unsafe library name: ${s}`);
  return `'${s}'`;
};

export function parseTsv(lang: string, out: string): Sym[] {
  const syms: Sym[] = [];
  for (const line of out.split('\n')) {
    const f = line.replace(/\r$/, '').split('\t');
    if (f.length < 5 || !f[1] && !f[2]) continue;
    syms.push({ lang, kind: f[0], pkg: f[1], name: f[2], sig: f[3].slice(0, 300), src: f[4] });
  }
  return syms;
}

const has = (root: string, names: string[]) => names.some((n) => existsSync(join(root, n)));
const hasExt = (root: string, exts: string[], depth = 3): boolean => {
  const walk = (dir: string, d: number): boolean => {
    let ents: import('node:fs').Dirent[];
    try {
      ents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'target' || e.name === 'build') continue;
      if (e.isFile() && exts.some((x) => e.name.endsWith(x))) return true;
      if (e.isDirectory() && d > 0 && walk(join(dir, e.name), d - 1)) return true;
    }
    return false;
  };
  return walk(root, depth);
};

// ---------------------------------------------------------------- Java

const JAVA_CLASS_AWK = `awk -v j="$j" '{ s=$1; sub(/\\.class$/, "", s); n=split(s, a, "/"); p=a[1]; for (i=2; i<n; i++) p=p "." a[i]; if (n > 1) print "class\\t" p "\\t" a[n] "\\t\\t" j }'`;

export const java: Extractor = {
  lang: 'java',
  detect: (root) => has(root, ['build.gradle', 'build.gradle.kts', 'pom.xml']) || hasExt(root, ['.java']),
  warm: () => `
list() { if command -v unzip >/dev/null; then unzip -Z1 "$1" 2>/dev/null; else jar tf "$1" 2>/dev/null; fi; }
find "$HOME/.gradle/caches/modules-2/files-2.1" "$HOME/.m2/repository" -name '*.jar' ! -name '*-sources.jar' ! -name '*-javadoc.jar' 2>/dev/null | head -400 | while IFS= read -r j; do
  list "$j" | grep '\\.class$' | grep -v -e '\\$' -e 'module-info' -e 'package-info' | ${JAVA_CLASS_AWK}
done
jc=$(command -v javac || command -v java)
if [ -n "$jc" ]; then
  jh=$(dirname "$(dirname "$(readlink -f "$jc")")")
  ji="$jh/bin/jimage"; [ -x "$ji" ] || ji=jimage
  j=jdk
  "$ji" list "$jh/lib/modules" 2>/dev/null | grep -E '^ +(java|javax)/' | grep -v -e '\\$' -e 'module-info' -e 'package-info' | ${JAVA_CLASS_AWK}
fi`,
  members: (fqcn, src) => `javap -public ${src && src !== 'jdk' ? `-cp ${q(src)} ` : ''}${q(fqcn)} 2>/dev/null`,
  parse(out, pkg, src) {
    if (pkg === undefined) return parseTsv('java', out);
    return parseJavap(out, pkg, src ?? 'jdk');
  },
};

/** javap -public output → the class's header line and its members, each with its full signature. */
export function parseJavap(out: string, fqcn: string, src: string): Sym[] {
  const syms: Sym[] = [];
  const simple = fqcn.split('.').pop() ?? fqcn;
  for (const raw of out.split('\n')) {
    const line = raw.trim().replace(/\r$/, '');
    if (!line || line.startsWith('Compiled from') || line === '}') continue;
    if (line.endsWith('{')) {
      // The class header, kept for its type parameters (`interface io.reactivex.functions.BiFunction<T1, T2, R>`).
      const head = line.slice(0, -1).trim().replace(/^public\s+/, '').replace(/\s+(extends|implements)\s.*$/, '');
      syms.push({ lang: 'java', pkg: fqcn, name: simple, kind: 'header', sig: head, src });
      continue;
    }
    if (!line.endsWith(';')) continue;
    const sig = line
      .slice(0, -1)
      .replace(/^public\s+/, '')
      .replace(/\s+throws\s+[\w.$, ]+$/, '')
      .replace(/\b(java\.lang|java\.util\.function)\./g, '');
    const m = sig.match(/([A-Za-z_$][\w$]*)\s*\(/);
    if (m) {
      const ctor = m[1] === simple || m[1] === fqcn.split('.').pop();
      syms.push({ lang: 'java', pkg: fqcn, name: ctor ? simple : m[1], kind: ctor ? 'ctor' : 'method', sig, src });
      continue;
    }
    const f = sig.match(/([A-Za-z_$][\w$]*)$/);
    if (f) syms.push({ lang: 'java', pkg: fqcn, name: f[1], kind: 'field', sig, src });
  }
  return syms;
}

// ---------------------------------------------------------------- Rust

// Items: `pub fn`, `pub(crate) struct`, impl/trait heads, indented fns inside them, macros. Keep the parentheses
// balanced: an unclosed group made grep fail inside `2>/dev/null` and the index silently held only crate names.
const RUST_GREP = `grep -rnE --include='*.rs' '^[[:space:]]*pub([(][^)]*[)])?[[:space:]]+((async|const|unsafe|extern[[:space:]]+[^[:space:]]+)[[:space:]]+)*(fn|struct|enum|trait|type|const|static|mod|union)[[:space:]]+[A-Za-z_]|^[[:space:]]*(pub[[:space:]]+)?(unsafe[[:space:]]+)?(impl|trait)([[:space:]<]|$)|^[[:space:]]+fn[[:space:]]+[A-Za-z_]|macro_rules![[:space:]]*[A-Za-z_]'`;

export const rust: Extractor = {
  lang: 'rust',
  detect: (root) => has(root, ['Cargo.toml']),
  warm: () => `
reg="\${CARGO_HOME:-$HOME/.cargo}/registry/src"
for d in "$reg"/*/*/; do
  [ -d "$d/src" ] || continue
  printf '@crate\\t%s\\n' "$(basename "$d")"
  (cd "$d" && ${RUST_GREP} src 2>/dev/null | head -4000)
done
sr=$(rustc --print sysroot 2>/dev/null)
lib="$sr/lib/rustlib/src/rust/library"
if [ -d "$lib" ]; then
  for c in std core alloc collections; do
    [ -d "$lib/$c/src" ] || continue
    printf '@crate\\t%s\\n' "$c"
    (cd "$lib/$c" && ${RUST_GREP} src 2>/dev/null | head -20000)
  done
fi`,
  // Without rust-src in the image the std table stands in for it.
  parse: (out) => [...parseRustGrep(out), ...(/^@crate	std$/m.test(out) ? [] : rustStd())],
};

/** `rand-0.8.5` → `rand`; crate names use `_` in paths where the package uses `-`. */
export const crateName = (dir: string) => dir.replace(/-\d[\w.+-]*$/, '').replace(/-/g, '_');

/**
 * Grep lines from a crate (`src/a/b.rs:12:    pub fn x(...) {`, in file order) → items. Methods inside an `impl` or
 * `trait` block are also filed under `crate::Type`, so "no method named x found for struct Type" can list Type's methods.
 */
export function parseRustGrep(out: string): Sym[] {
  const syms: Sym[] = [];
  let crate = '';
  let src = '';
  let file = '';
  let owner: string | null = null;
  for (const raw of out.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('@crate\t')) {
      src = line.slice(7);
      crate = crateName(src);
      syms.push({ lang: 'rust', pkg: '(crates)', name: crate, kind: 'crate', sig: src, src });
      continue;
    }
    const m = line.match(/^([^:]+):\d+:(.*)$/);
    if (!m || !crate) continue;
    if (m[1] !== file) {
      file = m[1];
      owner = null;
    }
    const text = m[2];
    const mod = modPath(crate, file);
    const head = text.match(/^\s*(?:pub\s+)?(?:unsafe\s+)?impl\b(?:<[^>]*>)?\s*(?:[\w:<>, ]+\s+for\s+)?([A-Za-z_]\w*)/);
    if (head && /^\s*(?:pub\s+)?(?:unsafe\s+)?impl\b/.test(text)) {
      owner = head[1];
      continue;
    }
    const trait = text.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_]\w*)/);
    if (trait) {
      owner = trait[1];
      if (/^\s*pub/.test(text)) syms.push(item(crate, mod, 'trait', trait[1], text, src));
      continue;
    }
    const mac = text.match(/macro_rules!\s*([A-Za-z_]\w*)/);
    if (mac) {
      syms.push(item(crate, mod, 'macro', `${mac[1]}!`, text, src));
      continue;
    }
    const it = text.match(/^(\s*)(pub(?:\([^)]*\))?\s+)?(?:(?:async|const|unsafe|extern "C")\s+)*(fn|struct|enum|type|const|static|mod|union)\s+([A-Za-z_]\w*)/);
    if (!it) continue;
    const [, indent, pub, kind, name] = it;
    if (indent.length === 0 && kind !== 'fn') owner = null;
    if (kind === 'fn' && indent.length > 0 && owner) {
      syms.push({ lang: 'rust', pkg: `${crate}::${owner}`, name, kind: 'method', sig: clean(text), src });
      continue;
    }
    if (pub) syms.push(item(crate, mod, kind, name, text, src));
  }
  return syms;
}

const clean = (t: string) => t.trim().replace(/\s*\{.*$/, '').replace(/\s+/g, ' ').slice(0, 200);
const item = (crate: string, mod: string, kind: string, name: string, text: string, src: string): Sym => ({
  lang: 'rust', pkg: crate, name, kind, sig: `${mod} — ${clean(text)}`, src,
});

/** `src/a/b.rs` → `crate::a::b`; `src/a/mod.rs` → `crate::a`; `src/lib.rs` → `crate`. */
export function modPath(crate: string, file: string): string {
  const p = file.replace(/^src\//, '').replace(/\.rs$/, '').split('/');
  if (p.at(-1) === 'mod' || p.at(-1) === 'lib' || p.at(-1) === 'main') p.pop();
  return [crate, ...p].join('::');
}

// ---------------------------------------------------------------- Go

export const go: Extractor = {
  lang: 'go',
  detect: (root) => has(root, ['go.mod']),
  warm: () => `
go list std 2>/dev/null | grep -v -e internal -e vendor | awk '{ print "package\\t(packages)\\t" $1 "\\t\\tstd" }'
mc=$(go env GOMODCACHE 2>/dev/null)
[ -n "$mc" ] && find "$mc" -maxdepth 5 -name go.mod -not -path '*/cache/*' 2>/dev/null | head -300 | while IFS= read -r f; do
  d=$(dirname "$f"); m=\${d#"$mc"/}; printf 'package\\t(packages)\\t%s\\t\\t%s\\n' "\${m%@*}" "$d"
done`,
  members: (pkg, src) => {
    // `strings` → package members; `strings.Builder` → that type's methods.
    const last = pkg.split('/').pop() ?? pkg;
    const isType = last.includes('.') && !src?.startsWith('/');
    if (!src || src === 'std' || isType) {
      return isType
        ? `go doc -all ${q(pkg)} 2>/dev/null | grep -E '^func |^    [A-Z][A-Za-z0-9_]* ' | sed 's/^/@type\\t/'`
        : `go doc -short ${q(pkg)} 2>/dev/null`;
    }
    return `grep -rhE '^(func|type) (\\([^)]*\\) )?[A-Z]' --include='*.go' ${q(src)} 2>/dev/null | grep -v _test.go | head -2000`;
  },
  parse(out, pkg) {
    if (pkg === undefined) return parseTsv('go', out);
    return parseGoDoc(out, pkg);
  },
};

export function parseGoDoc(out: string, pkg: string): Sym[] {
  const syms: Sym[] = [];
  for (const raw of out.split('\n')) {
    const line = raw.replace(/\r$/, '').replace(/^@type\t/, '').trimEnd();
    const t = line.trim();
    let m = t.match(/^func \([^)]*\)\s*([A-Za-z_]\w*)/);
    if (m) {
      syms.push({ lang: 'go', pkg, name: m[1], kind: 'method', sig: t.replace(/\s*\{$/, ''), src: 'go doc' });
      continue;
    }
    m = t.match(/^func ([A-Za-z_]\w*)/);
    if (m) {
      syms.push({ lang: 'go', pkg, name: m[1], kind: 'func', sig: t.replace(/\s*\{$/, ''), src: 'go doc' });
      continue;
    }
    m = t.match(/^(type|const|var) ([A-Z]\w*)/);
    if (m) {
      syms.push({ lang: 'go', pkg, name: m[2], kind: m[1], sig: t.replace(/\s*\{.*$/, ''), src: 'go doc' });
      continue;
    }
    // A struct field line from `go doc -all pkg.Type`.
    m = line.match(/^ {4}([A-Z]\w*)\s+(\S.*)$/);
    if (m && raw.startsWith('@type')) syms.push({ lang: 'go', pkg, name: m[1], kind: 'field', sig: `${m[1]} ${m[2]}`, src: 'go doc' });
  }
  return syms;
}

// ---------------------------------------------------------------- Python

// Never the WindowsApps alias: running it opens the Microsoft Store.
const PY = 'py=; for c in python3 python; do p=$(command -v $c) || continue; case "$p" in *WindowsApps*) continue;; esac; py=$p; break; done';

export const python: Extractor = {
  lang: 'python',
  detect: (root) => has(root, ['pyproject.toml', 'setup.py', 'requirements.txt']) || hasExt(root, ['.py']),
  warm: () => `${PY}
"$py" - <<'EOF'
import sys, pkgutil
names = set(getattr(sys, 'stdlib_module_names', ())) | set(sys.builtin_module_names)
for m in pkgutil.iter_modules():
    names.add(m.name)
for n in sorted(names):
    if not n.startswith('_'):
        print('module\\t(modules)\\t' + n + '\\t\\tpython')
EOF`,
  members: (pkg) => `${PY}
LIBQ=${q(pkg)} "$py" - <<'EOF'
import importlib, inspect, os, pkgutil, warnings
warnings.simplefilter('ignore')
q = os.environ['LIBQ']
parts = q.split('.')
obj = None
for i in range(len(parts), 0, -1):
    try:
        obj = importlib.import_module('.'.join(parts[:i]))
    except Exception:
        continue
    try:
        for p in parts[i:]:
            obj = getattr(obj, p)
    except Exception:
        obj = None
    break
if obj is not None:
    for n in sorted(dir(obj)):
        if n.startswith('_'):
            continue
        try:
            v = getattr(obj, n)
        except Exception:
            continue
        k = 'class' if inspect.isclass(v) else 'module' if inspect.ismodule(v) else 'function' if callable(v) else 'attr'
        try:
            s = n + str(inspect.signature(v)) if callable(v) else n + ': ' + type(v).__name__
        except Exception:
            s = n + '(...)' if callable(v) else n
        print('\\t'.join([k, q, n, s.replace('\\t', ' ').replace('\\n', ' ')[:250], 'python']))
    if hasattr(obj, '__path__'):
        for m in pkgutil.iter_modules(obj.__path__):
            if not m.name.startswith('_'):
                print('\\t'.join(['module', q, m.name, q + '.' + m.name, 'python']))
EOF`,
  parse: (out) => parseTsv('python', out),
};

// ---------------------------------------------------------------- JavaScript / TypeScript

export const JS_GLOBALS = /^(Array|String|Object|Math|JSON|Number|Promise|Map|Set|WeakMap|Date|RegExp|Reflect|BigInt|Symbol|Intl)(\.prototype)?$/;

export const javascript: Extractor = {
  lang: 'javascript',
  detect: (root) => has(root, ['package.json']),
  warm: () => `
for d in ./node_modules /npm-install/node_modules "$(npm root -g 2>/dev/null)"; do
  [ -d "$d" ] || continue
  for p in "$d"/* "$d"/@*/*; do
    [ -f "$p/package.json" ] || continue
    n=\${p#"$d"/}; printf 'package\\t(packages)\\t%s\\t\\t%s\\n' "$n" "$d"
  done
done
node -e 'for (const m of require("module").builtinModules) if (!m.startsWith("_")) console.log("package\\t(packages)\\t" + m + "\\t\\tnode")' 2>/dev/null`,
  members: (pkg, src) => `LIBQ=${q(pkg)} LIBD=${q(src && src !== 'node' ? src : '.')} node -e '
const q = process.env.LIBQ, d = process.env.LIBD;
let o;
if (/${JS_GLOBALS.source}/.test(q)) o = q.split(".").reduce((a, k) => a[k], globalThis);
else { const r = require("module").createRequire(require("path").resolve(d) + "/"); try { o = r(q); } catch { o = require(q); } }
const seen = new Set();
for (let x = o; x && x !== Object.prototype && x !== Function.prototype; x = Object.getPrototypeOf(x)) {
  for (const n of Object.getOwnPropertyNames(x)) {
    if (seen.has(n) || n.startsWith("_") || n === "constructor") continue; seen.add(n);
    let v; try { v = o[n]; } catch { continue; }
    const k = typeof v === "function" ? (/^class\\b/.test(Function.prototype.toString.call(v)) ? "class" : "function") : typeof v;
    const s = typeof v === "function" ? n + "(" + Array.from({ length: v.length }, (_, i) => "a" + i).join(", ") + ")" : n;
    console.log([k, q, n, s, d].join("\\t"));
  }
  if (!/prototype$/.test(q) && typeof o === "object") break;
}' 2>/dev/null`,
  parse: (out) => parseTsv('javascript', out),
};

// ---------------------------------------------------------------- C++

export const cpp: Extractor = {
  lang: 'cpp',
  detect: (root) => has(root, ['CMakeLists.txt', 'Makefile']) && hasExt(root, ['.cpp', '.cc', '.hpp', '.h']),
  warm: () => `
for d in /usr/include/c++/*/; do
  [ -d "$d" ] || continue
  ls "$d" | grep -v '\\.' | awk '{ print "header\\t(headers)\\t" $1 "\\t\\tlibstdc++" }'
done
(cd /usr/include 2>/dev/null && find . -maxdepth 4 \\( -name '*.h' -o -name '*.hpp' \\) 2>/dev/null | sed 's|^\\./||' | head -20000 | awk '{ print "header\\t(headers)\\t" $1 "\\t\\t/usr/include" }')
cxx=$(command -v g++ || command -v clang++)
[ -n "$cxx" ] && echo '#include <bits/stdc++.h>' | "$cxx" -std=c++20 -E -P -x c++ - 2>/dev/null \\
  | grep -oE '\\b(class|struct|enum|union|using|typedef)[[:space:]]+[a-z][A-Za-z0-9_]*' | awk '{ print $2 }' | sort -u \\
  | awk '{ print "name\\tstd\\t" $1 "\\t\\tstandard headers" }'`,
  parse: (out) => parseTsv('cpp', out),
};

export const EXTRACTORS: Extractor[] = [java, rust, go, python, javascript, cpp];
export const byLang = (lang: string) => EXTRACTORS.find((e) => e.lang === lang) ?? null;
