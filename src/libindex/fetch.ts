import { readZip, readTarGz, type Files } from './archive';
import { parseClass } from './classfile';
import type { Dep } from './deps';
import { crateName, parseRustGrep } from './extract';
import type { Sym } from './store';

/**
 * Phase 2 of the library index: the API listing of a dependency the repository declares but the environment does not
 * have, fetched from its registry only after the user says yes (see lookup.ts). Nothing fetched is installed or run;
 * archives are read in memory and only names and signatures are kept.
 */

export type Http = (url: string, init?: RequestInit) => Promise<Response>;

export const MAX_BYTES = 30 * 1024 * 1024;
export const FETCH_MS = 30_000;
const UA = { 'User-Agent': 'parmanu-libindex' };

/**
 * A version that names one release. Cargo and npm need all three parts (`"0.8"` in Cargo.toml is the range ^0.8);
 * Maven and PyPI releases are often two-part (`4.13`, `2.31`). Range operators other than `=` mean a range.
 */
const exact = (v: string | undefined, parts = 3) => {
  const s = v?.trim().replace(/^(=|==|v)\s*/, '');
  if (!s || /^[\^~<>*]/.test(s)) return null;
  const re = parts === 3 ? /^\d+\.\d+\.\d+([-+][\w.]+)?$/ : /^\d+(\.\d+){1,3}([-+.]?[\w.]+)?$/;
  return re.test(s) ? s : null;
};

async function json(http: Http, url: string, signal: AbortSignal): Promise<Record<string, unknown>> {
  const r = await http(url, { headers: UA, signal });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return (await r.json()) as Record<string, unknown>;
}

/** Where the dependency's package file lives, and its archive format. Registry lookups pick a version when the manifest gave a range. */
export async function locate(dep: Dep, http: Http, signal: AbortSignal): Promise<{ url: string; format: 'zip' | 'tgz'; version: string }> {
  switch (dep.lang) {
    case 'java': {
      const [g, a] = dep.name.split(':');
      const base = `https://repo1.maven.org/maven2/${g.replaceAll('.', '/')}/${a}`;
      let v = exact(dep.version, 2);
      if (!v) {
        const r = await http(`${base}/maven-metadata.xml`, { headers: UA, signal });
        if (!r.ok) throw new Error(`maven metadata for ${dep.name}: HTTP ${r.status}`);
        const xml = await r.text();
        v = xml.match(/<release>([^<]+)<\/release>/)?.[1] ?? xml.match(/<latest>([^<]+)<\/latest>/)?.[1] ?? null;
        if (!v) throw new Error(`no release of ${dep.name} in maven metadata`);
      }
      return { url: `${base}/${v}/${a}-${v}.jar`, format: 'zip', version: v };
    }
    case 'rust': {
      let v = exact(dep.version);
      if (!v) {
        const j = await json(http, `https://crates.io/api/v1/crates/${encodeURIComponent(dep.name)}`, signal);
        const c = j.crate as { max_stable_version?: string; max_version?: string } | undefined;
        v = c?.max_stable_version ?? c?.max_version ?? null;
        if (!v) throw new Error(`no version of crate ${dep.name}`);
      }
      return { url: `https://static.crates.io/crates/${dep.name}/${dep.name}-${v}.crate`, format: 'tgz', version: v };
    }
    case 'javascript': {
      const v = exact(dep.version) ?? 'latest';
      const j = await json(http, `https://registry.npmjs.org/${dep.name.replace('/', '%2F')}/${v}`, signal);
      const tarball = (j.dist as { tarball?: string } | undefined)?.tarball;
      if (!tarball) throw new Error(`no tarball for ${dep.name}@${v}`);
      return { url: tarball, format: 'tgz', version: String(j.version ?? v) };
    }
    case 'python': {
      const v = exact(dep.version, 2);
      const j = await json(http, `https://pypi.org/pypi/${encodeURIComponent(dep.name)}${v ? `/${v}` : ''}/json`, signal);
      const urls = (j.urls as { packagetype: string; url: string; filename: string }[] | undefined) ?? [];
      // A pure-Python wheel first (any platform reads the same), then any wheel, then the source tarball.
      const pick =
        urls.find((u) => u.packagetype === 'bdist_wheel' && u.filename.endsWith('-none-any.whl')) ??
        urls.find((u) => u.packagetype === 'bdist_wheel') ??
        urls.find((u) => u.packagetype === 'sdist' && u.filename.endsWith('.tar.gz'));
      if (!pick) throw new Error(`no wheel or sdist for ${dep.name}`);
      return { url: pick.url, format: pick.packagetype === 'sdist' ? 'tgz' : 'zip', version: String((j.info as { version?: string })?.version ?? v) };
    }
    case 'go': {
      if (!dep.version) throw new Error(`go.mod gives no version for ${dep.name}`);
      // The module proxy spells capitals as !lowercase.
      const esc = (s: string) => s.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`);
      return { url: `https://proxy.golang.org/${esc(dep.name)}/@v/${esc(dep.version)}.zip`, format: 'zip', version: dep.version };
    }
  }
}

/** Downloads at most MAX_BYTES; a bigger body is refused rather than truncated (a cut zip has no central directory). */
export async function download(url: string, http: Http, signal: AbortSignal): Promise<Buffer> {
  const r = await http(url, { headers: UA, signal });
  if (!r.ok || !r.body) throw new Error(`${url}: HTTP ${r.status}`);
  const len = Number(r.headers.get('content-length') ?? 0);
  if (len > MAX_BYTES) throw new Error(`${url} is ${Math.round(len / 1e6)} MB, over the ${MAX_BYTES / 1e6} MB cap`);
  const parts: Uint8Array[] = [];
  let total = 0;
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new Error(`${url} is over the ${MAX_BYTES / 1e6} MB cap`);
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

const RUST_ITEM =
  /^\s*pub(\([^)]*\))?\s+((async|const|unsafe|extern\s+\S+)\s+)*(fn|struct|enum|trait|type|const|static|mod|union)\s+[A-Za-z_]|^\s*(pub\s+)?(unsafe\s+)?(impl|trait)([\s<]|$)|^\s+fn\s+[A-Za-z_]|macro_rules!\s*[A-Za-z_]/;

const text = (files: Files, f: string) => files.get(f)?.().toString('utf8') ?? '';
const LIMIT = 4000; // files read per package: enough for any API surface, bounded for monorepo-sized archives

/** Names and signatures from a fetched package, with the containers whose members are now complete. */
export function symbolsFrom(dep: Dep, files: Files, src: string): { syms: Sym[]; containers: string[] } {
  const names = [...files.keys()].slice(0, 50_000);
  const syms: Sym[] = [];
  switch (dep.lang) {
    case 'java': {
      for (const f of names.filter((n) => n.endsWith('.class') && !n.includes('$') && !/(module|package)-info/.test(n)).slice(0, LIMIT))
        syms.push(...parseClass(files.get(f)!(), src));
      break;
    }
    case 'rust': {
      // `name-1.2.3/src/a/b.rs`, grep-shaped so parseRustGrep files items under crate::module::Type as the warm does.
      const dir = names[0]?.split('/')[0] ?? dep.name;
      const lines = [`@crate\t${dir}`];
      for (const f of names.filter((n) => /^[^/]+\/src\/.*\.rs$/.test(n)).slice(0, LIMIT)) {
        const rel = f.slice(f.indexOf('/') + 1);
        text(files, f)
          .split(/\r?\n/)
          .forEach((l, i) => RUST_ITEM.test(l) && lines.push(`${rel}:${i + 1}:${l}`));
      }
      syms.push(...parseRustGrep(lines.join('\n')).map((s) => ({ ...s, src })));
      break;
    }
    case 'javascript': {
      // Declarations first (`index.d.ts` and friends), else CommonJS / ESM exports in the JS.
      const dts = names.filter((n) => n.endsWith('.d.ts')).slice(0, 400);
      const js = dts.length ? [] : names.filter((n) => /\.(c|m)?js$/.test(n) && !/(^|\/)(test|tests|dist\/umd)\//.test(n)).slice(0, 200);
      const seen = new Set<string>();
      const add = (name: string, kind: string, sig: string) => {
        if (seen.has(name)) return;
        seen.add(name);
        syms.push({ lang: 'javascript', pkg: dep.name, name, kind, sig: sig.trim().slice(0, 200), src });
      };
      for (const f of [...dts, ...js]) {
        for (const line of text(files, f).split(/\r?\n/)) {
          let m = line.match(/^\s*export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(function|class|const|let|var|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/);
          if (m) add(m[2], m[1], line.replace(/[{;]\s*$/, ''));
          else if ((m = line.match(/^\s*(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/))) add(m[1], 'export', line);
          else if ((m = line.match(/^\s*export\s*\{([^}]*)\}/)))
            for (const part of m[1].split(','))
              add(part.trim().split(/\s+as\s+/).pop()!.trim(), 'export', `export { ${part.trim()} }`);
        }
      }
      syms.push({ lang: 'javascript', pkg: '(packages)', name: dep.name, kind: 'package', sig: dep.name, src });
      break;
    }
    case 'python': {
      for (const f of names.filter((n) => n.endsWith('.py') && !/(^|\/)(tests?|testing|docs?)\//.test(n)).slice(0, LIMIT)) {
        // Wheels hold `pkg/mod.py`; sdists `name-1.0/src/pkg/mod.py`.
        let rel = f.replace(/^[^/]+-\d[^/]*\//, '').replace(/^src\//, '');
        if (rel.includes('.dist-info/') || rel.includes('.egg-info/')) continue;
        rel = rel.replace(/\.py$/, '').replace(/\/__init__$/, '');
        const mod = rel.replaceAll('/', '.');
        if (!/^[A-Za-z_][\w.]*$/.test(mod)) continue;
        syms.push({ lang: 'python', pkg: '(modules)', name: mod, kind: 'module', sig: mod, src });
        let cls: string | null = null;
        for (const line of text(files, f).split(/\r?\n/)) {
          let m = line.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*(\([^)]*\)?)/);
          if (m) {
            cls = null;
            if (!m[1].startsWith('_')) syms.push({ lang: 'python', pkg: mod, name: m[1], kind: 'function', sig: `${m[1]}${m[2]}`, src });
            continue;
          }
          if ((m = line.match(/^class\s+([A-Za-z_]\w*)/))) {
            cls = m[1];
            if (!cls.startsWith('_')) syms.push({ lang: 'python', pkg: mod, name: cls, kind: 'class', sig: line.replace(/:\s*$/, ''), src });
            continue;
          }
          if (cls && (m = line.match(/^\s{4}(?:async\s+)?def\s+([A-Za-z_]\w*)\s*(\([^)]*\)?)/)) && (!m[1].startsWith('_') || m[1] === '__init__'))
            syms.push({ lang: 'python', pkg: `${mod}.${cls}`, name: m[1], kind: 'method', sig: `${m[1]}${m[2]}`, src });
          else if (/^\S/.test(line) && !/^(#|@|\))/.test(line)) cls = null;
          if ((m = line.match(/^([A-Z][A-Z0-9_]*)\s*=/))) syms.push({ lang: 'python', pkg: mod, name: m[1], kind: 'constant', sig: m[1], src });
        }
      }
      break;
    }
    case 'go': {
      // `module@v1.2.3/sub/file.go` → package `module/sub`.
      for (const f of names.filter((n) => n.endsWith('.go') && !n.endsWith('_test.go') && !/\/(internal|testdata|vendor)\//.test(n)).slice(0, LIMIT)) {
        const at = f.indexOf('@');
        const slash = f.indexOf('/', at);
        const dir = f.slice(slash + 1, f.lastIndexOf('/') > slash ? f.lastIndexOf('/') : slash);
        const pkg = dir && f.lastIndexOf('/') > slash ? `${dep.name}/${dir}` : dep.name;
        syms.push({ lang: 'go', pkg: '(packages)', name: pkg, kind: 'package', sig: pkg, src });
        for (const line of text(files, f).split(/\r?\n/)) {
          let m = line.match(/^func\s+\(\s*\w*\s*\*?([A-Z]\w*)(?:\[[^\]]*\])?\s*\)\s*([A-Z]\w*)/);
          if (m) {
            syms.push({ lang: 'go', pkg: `${pkg}.${m[1]}`, name: m[2], kind: 'method', sig: line.replace(/\s*\{\s*$/, ''), src });
            continue;
          }
          if ((m = line.match(/^func\s+([A-Z]\w*)/))) syms.push({ lang: 'go', pkg, name: m[1], kind: 'func', sig: line.replace(/\s*\{\s*$/, ''), src });
          else if ((m = line.match(/^type\s+([A-Z]\w*)/))) syms.push({ lang: 'go', pkg, name: m[1], kind: 'type', sig: line.replace(/\s*\{.*$/, ''), src });
        }
      }
      break;
    }
  }
  const dedup = new Map(syms.map((s) => [`${s.pkg}\0${s.name}\0${s.kind}\0${s.sig}`, s]));
  const out = [...dedup.values()];
  const containers = [...new Set(out.filter((s) => !s.pkg.startsWith('(')).map((s) => s.pkg))];
  return { syms: out, containers };
}

/** Is the dependency already in the index (installed in the image, or fetched earlier)? */
export function installed(dep: Dep, has: { pkgs: (lang: string, pseudo: string) => string[]; fromSrc: (lang: string, like: string) => boolean }): boolean {
  if (has.fromSrc(dep.lang, `web:%${dep.name.split(':').pop()}%`)) return true;
  switch (dep.lang) {
    case 'java':
      return has.fromSrc('java', `%/${dep.name.split(':')[1]}-%.jar`);
    case 'rust':
      return has.pkgs('rust', '(crates)').includes(crateName(dep.name));
    case 'javascript':
      return has.pkgs('javascript', '(packages)').includes(dep.name);
    case 'python': {
      const mod = dep.name.toLowerCase().replace(/[-.]/g, '_');
      return has.pkgs('python', '(modules)').some((m) => m.toLowerCase() === mod);
    }
    case 'go':
      return has.pkgs('go', '(packages)').some((p) => p === dep.name || p.startsWith(`${dep.name}/`));
  }
}

/** Fetch, read and list a dependency. Throws on any failure; the caller reports it to the model as text. */
export async function fetchListing(dep: Dep, http: Http = fetch): Promise<{ syms: Sym[]; containers: string[]; url: string; version: string }> {
  const signal = AbortSignal.timeout(FETCH_MS);
  const where = await locate(dep, http, signal);
  const buf = await download(where.url, http, signal);
  const files = where.format === 'zip' ? readZip(buf) : readTarGz(buf);
  const { syms, containers } = symbolsFrom(dep, files, `web:${where.url}`);
  if (!syms.length) throw new Error(`nothing usable in ${where.url}`);
  return { syms, containers, url: where.url, version: where.version };
}
