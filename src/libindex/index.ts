import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Ledger } from '../ledger/ledger';
import { runShell, type ShellResult } from '../tools/shell';
import { type Embedder, embedderFromEnv, embedPending, fuse, nearestIds } from './embed';
import { declaredDeps, depForQuery, depKey, type Dep } from './deps';
import { byLang, EXTRACTORS, JS_GLOBALS, SAFE_ARG } from './extract';
import { fetchListing, installed, type Http } from './fetch';
import { nearest } from './rank';
import { Store, type Sym } from './store';

export type Runner = (script: string, timeoutMs: number) => Promise<ShellResult>;

const WARM_MS = 90_000;
const MEMBERS_MS = 10_000;

/** What the index knows about `container.name`. */
export interface Finding {
  lang: string;
  /** The package, class, module or crate the name was looked for in, as the index names it. */
  container: string;
  name: string;
  /** found: rows for the name; missing: the container's members are indexed and the name is not among them. */
  status: 'found' | 'missing' | 'unknown';
  rows: Sym[];
  /** The container's nearest names, best first, each with its rows (signatures). */
  near: { name: string; rows: Sym[] }[];
  /** Where else the exact name exists (another package, another class). */
  elsewhere: Sym[];
}

/**
 * Where an extractor runs: ANU_LIB_EXEC (an eval points it at the sandbox image, because the model's bash runs on the
 * host there while the tests run in the image), else ANU_EXEC (the model's own prefix), else the host shell.
 */
export function libRunner(root: string, env: Record<string, string | undefined> = process.env): Runner {
  const exec = env.ANU_LIB_EXEC?.trim();
  return (script, ms) => runShell(script, root, ms, exec ? { exec } : {});
}

const LOCKFILES = ['build.gradle', 'build.gradle.kts', 'pom.xml', 'Cargo.toml', 'Cargo.lock', 'go.mod', 'go.sum', 'package.json', 'package-lock.json', 'requirements.txt', 'pyproject.toml'];

/**
 * The store is per environment: the docker image id behind a `docker` prefix (every exercise in an eval shares the
 * image, so it is indexed once), else the project's dependency files.
 */
export async function envKey(root: string, env: Record<string, string | undefined> = process.env): Promise<string> {
  const h = createHash('sha256');
  const prefix = (env.ANU_LIB_EXEC || env.ANU_EXEC || '').trim();
  if (/^docker\s/.test(prefix)) {
    const target = prefix.split(/\s+/).at(-1) ?? '';
    for (const args of [['container', 'inspect', '-f', '{{.Image}}', target], ['image', 'inspect', '-f', '{{.Id}}', target]]) {
      try {
        const p = Bun.spawnSync(['docker', ...args], { stdout: 'pipe', stderr: 'ignore' });
        const id = p.stdout.toString().trim();
        if (p.exitCode === 0 && id) return `img-${id.replace(/^sha256:/, '').slice(0, 16)}`;
      } catch {
        break;
      }
    }
    h.update(prefix);
  } else {
    h.update(prefix);
    h.update(root);
    for (const f of LOCKFILES) {
      const p = join(root, f);
      if (existsSync(p)) h.update(f).update(readFileSync(p));
    }
  }
  return `env-${h.digest('hex').slice(0, 16)}`;
}

/** Bump when an extractor or the schema changes, so an index built by the old code is rebuilt rather than trusted. */
export const INDEX_VERSION = 2;

export const defaultStorePath = (key: string, env: Record<string, string | undefined> = process.env) =>
  join(env.ANU_LIBINDEX_DIR || join(homedir(), '.anu', 'libindex'), `${key}.v${INDEX_VERSION}.sqlite`);

const parent = (q: string) => {
  const i = Math.max(q.lastIndexOf('.'), q.lastIndexOf('::') >= 0 ? q.lastIndexOf('::') : -1);
  if (i <= 0) return null;
  const sep = q.startsWith('::', i) ? 2 : 1;
  return { container: q.slice(0, i), name: q.slice(i + sep) };
};

/**
 * The library index: what the installed dependencies really contain, so a missing-symbol error can be answered with
 * the names that do exist. Package and class names are listed once per environment (warm); a class's or package's
 * members are read the first time something asks (javap, go doc, python introspection).
 */
export class LibIndex {
  private warming: Promise<void> | null = null;
  private loading = new Map<string, Promise<void>>();

  constructor(
    readonly store: Store,
    private readonly run: Runner,
    readonly langs: string[],
    private readonly ledger?: Ledger,
    /** The repository root, for its declared dependencies (fetching a listing the environment lacks). */
    readonly root?: string,
  ) {}

  /** Meaning search for questions in words (ANU_EMBED_URL); null leaves full-text search alone. */
  embedder: Embedder | null = null;
  private vecCache: { id: number; vec: Float32Array }[] | null = null;
  /** Registry access for fetched listings; tests replace it. */
  http: Http = fetch;
  /** Dependencies already offered for fetching in this run: the question is asked once per dependency. */
  private readonly offered = new Set<string>();
  private declared: Dep[] | null = null;

  /** Detects the repository's languages; null when none has an extractor or ANU_LIBINDEX=0. */
  static async open(root: string, opts: { ledger?: Ledger; env?: Record<string, string | undefined> } = {}): Promise<LibIndex | null> {
    const env = opts.env ?? process.env;
    if (env.ANU_LIBINDEX === '0') return null;
    const langs = EXTRACTORS.filter((e) => e.detect(root)).map((e) => e.lang);
    if (!langs.length) return null;
    try {
      const store = new Store(defaultStorePath(await envKey(root, env), env));
      const lib = new LibIndex(store, libRunner(root, env), langs, opts.ledger, root);
      lib.embedder = embedderFromEnv(env);
      return lib;
    } catch (e) {
      opts.ledger?.append('libindex_error', { stage: 'open', message: e instanceof Error ? e.message : String(e) });
      return null;
    }
  }

  isWarm(lang: string): boolean {
    return this.store.get(`warm:${lang}`) !== null;
  }

  /** Lists names for each language not yet indexed in this environment. Never throws; safe to leave unawaited. */
  warm(): Promise<void> {
    this.warming ??= (async () => {
      for (const lang of this.langs) {
        // The run may end (and close the store) while a slow warm is still going.
        if (this.closed || this.isWarm(lang)) continue;
        const ex = byLang(lang);
        if (!ex) continue;
        const t0 = Date.now();
        try {
          const r = await this.run(ex.warm(), WARM_MS);
          const syms = (ex.parse ?? ((o: string) => parseDefault(lang, o)))(r.output);
          if (r.timedOut && !syms.length) throw new Error(`warm timed out after ${WARM_MS / 1000}s`);
          if (this.closed) return;
          this.store.add(syms);
          this.store.set(`warm:${lang}`, String(syms.length));
          this.ledger?.append('libindex_warm', { lang, symbols: syms.length, ms: Date.now() - t0 });
        } catch (e) {
          this.ledger?.append('libindex_error', { stage: 'warm', lang, message: e instanceof Error ? e.message : String(e) });
        }
      }
      // Embedding the whole index can take minutes; it runs behind the run, and word queries embed what they need.
      if (this.embedder && !this.closed) void this.embedAll();
    })();
    return this.warming;
  }

  /** The source (jar, module dir) to read `container`'s members from, or undefined when it is not a loadable container. */
  private source(lang: string, container: string): string | null | undefined {
    if (!SAFE_ARG.test(container)) return undefined;
    const p = parent(container);
    switch (lang) {
      case 'java': {
        if (!p) return undefined;
        const row = this.store.named(p.name, 'java').find((r) => r.pkg === p.container && r.kind === 'class');
        return row ? row.src : undefined;
      }
      case 'go': {
        const pkg = this.store.inPkg('(packages)', 'go').find((r) => r.name === container);
        if (pkg) return pkg.src;
        if (p && this.store.inPkg('(packages)', 'go').some((r) => r.name === p.container) && /^[A-Z]/.test(p.name)) return null;
        return undefined;
      }
      case 'python': {
        const top = container.split('.')[0];
        return this.store.named(top, 'python').some((r) => r.pkg === '(modules)') || top === 'builtins' ? null : undefined;
      }
      case 'javascript': {
        if (JS_GLOBALS.test(container)) return null;
        const pkg = this.store.inPkg('(packages)', 'javascript').find((r) => r.name === container);
        return pkg ? pkg.src : undefined;
      }
      default:
        return undefined;
    }
  }

  /** Reads `container`'s members into the store once. Resolves false when there is nothing to read. */
  async load(lang: string, container: string): Promise<boolean> {
    if (this.store.isLoaded(lang, container)) return true;
    const ex = byLang(lang);
    const src = this.source(lang, container);
    if (!ex?.members || src === undefined) return false;
    const key = `${lang}\0${container}`;
    let p = this.loading.get(key);
    if (!p) {
      p = (async () => {
        const script = ex.members!(container, src);
        if (!script) return;
        try {
          const r = await this.run(script, MEMBERS_MS);
          const syms = ex.parse ? ex.parse(r.output, container, src) : parseDefault(lang, r.output);
          this.store.add(syms);
          if (!r.timedOut) this.store.markLoaded(lang, container);
        } catch (e) {
          this.ledger?.append('libindex_error', { stage: 'members', lang, container, message: e instanceof Error ? e.message : String(e) });
        }
      })();
      this.loading.set(key, p);
    }
    await p;
    this.loading.delete(key);
    return this.store.isLoaded(lang, container);
  }

  /** The member names of a container (the classes of a package, the methods of a class), loading them if needed. */
  private async membersOf(lang: string, container: string): Promise<Sym[]> {
    await this.load(lang, container);
    return this.store.inPkg(container, lang).filter((r) => r.kind !== 'header');
  }

  /**
   * Does `name` exist in `container`? Only says "missing" when the container's members are really indexed, so a hint
   * never claims a name does not exist because the index is incomplete.
   */
  async check(lang: string, container: string, name: string): Promise<Finding> {
    const members = await this.membersOf(lang, container);
    const rows = members.filter((r) => r.name === name);
    const elsewhere = this.store.named(name, lang).filter((r) => r.pkg !== container && r.kind !== 'header').slice(0, 5);
    if (rows.length || !members.length) {
      return { lang, container, name, status: rows.length ? 'found' : 'unknown', rows, near: [], elsewhere };
    }
    const names = nearest(name, members.map((r) => r.name), 5);
    const near: Finding['near'] = [];
    for (const [i, n] of names.entries()) {
      let rs = members.filter((r) => r.name === n);
      // The best Java suggestion is a class: show its type parameters and its first method, not a bare name.
      if (i === 0 && lang === 'java' && rs.some((r) => r.kind === 'class')) {
        const fq = `${container}.${n}`;
        await this.load(lang, fq);
        const own = this.store.inPkg(fq, lang);
        rs = [...own.filter((r) => r.kind === 'header'), ...own.filter((r) => r.kind === 'method').slice(0, 2)];
        if (!rs.length) rs = members.filter((r) => r.name === n);
      }
      near.push({ name: n, rows: rs });
    }
    return { lang, container, name, status: 'missing', rows: [], near, elsewhere };
  }

  /** The languages to try for a query, the repository's first. */
  private langsFor(lang?: string): string[] {
    if (lang) return [lang];
    return [...new Set([...this.langs, ...EXTRACTORS.map((e) => e.lang).filter((l) => this.store.count(l) > 0)])];
  }

  /**
   * Answers the `lookup` tool. A dotted or `::` path is resolved as container + name (closest existing container if
   * the full one is unknown); a single word is looked for everywhere; anything else is full-text search.
   */
  async lookup(query: string, lang?: string): Promise<string> {
    return (await this.query(query, lang)).text;
  }

  /** The lookup answer, and whether it was a miss (no container or name found), which may warrant a fetch. */
  async query(query: string, lang?: string): Promise<{ text: string; miss: boolean }> {
    const q = query.trim().replace(/\(.*$/, '').replace(/^import\s+/, '').replace(/;$/, '');
    const langs = this.langsFor(lang);
    if (!langs.length) return { text: 'The library index has no languages for this repository.', miss: false };
    const building = langs.filter((l) => !this.isWarm(l));
    if (building.length === langs.length && this.warming) {
      await Promise.race([this.warming, Bun.sleep(3000)]);
      if (langs.every((l) => !this.isWarm(l))) return { text: `The library index is still building (${building.join(', ')}); try again shortly.`, miss: false };
    }
    let out = '';
    let miss = false;
    if (/\s/.test(q) || !SAFE_ARG.test(q)) {
      // An empty reply reads to a model like a broken tool; say plainly that nothing matched.
      out = await this.fts(query, langs);
      miss = !out;
      if (!out) out = `Nothing in the library index matches "${query}" (${langs.join(', ')}).`;
    }
    else {
      // Every language answers, and the most certain answer wins: Python `os.path.joinn` must not be judged by Go's
      // `os` package ("`path` does not exist in os") because Go happened to be tried first.
      // `::` is Rust or C++ syntax and `.` is not Rust's; the repository's own languages outrank the image's others.
      const fits = (l: string) => (q.includes('::') ? l === 'rust' || l === 'cpp' : !(l === 'rust' && q.includes('.')));
      const tried = langs.filter(fits);
      const answers = await Promise.all(
        tried.map(async (l) => {
          const a = await this.resolve(l, q);
          return a.weight < 0 ? a : { ...a, weight: a.weight + (this.langs.includes(l) ? 500 : 0) };
        }),
      );
      const best = answers.reduce((a, b) => (b.weight > a.weight ? b : a), { text: '', weight: -1 });
      out = best.text;
      // Below 1000 nothing was found: at best the closest existing container, saying the name is not in it.
      miss = best.weight < 1000;
      if (!out) out = (await this.fts(q, langs)) || `Nothing named \`${q}\` in the library index (${langs.join(', ')}).`;
    }
    this.ledger?.append('lookup', { query, lang: lang ?? null, chars: out.length });
    return { text: out, miss };
  }

  /**
   * A dependency the repository declares, that the query is probably about, that is not in the index, and that has not
   * been offered in this run or declined before. Null when there is nothing to offer.
   */
  fetchCandidate(query: string, lang?: string): Dep | null {
    if (!this.root) return null;
    this.declared ??= declaredDeps(this.root);
    const dep = depForQuery(this.declared, query, lang);
    if (!dep) return null;
    const key = depKey(dep);
    if (this.offered.has(key) || this.store.declinedDep(key)) return null;
    const has = {
      pkgs: (l: string, pseudo: string) => this.store.inPkg(pseudo, l).map((r) => r.name),
      fromSrc: (l: string, like: string) => this.store.hasSrc(l, like),
    };
    if (installed(dep, has)) return null;
    this.offered.add(key);
    return dep;
  }

  /** Fetches a declared dependency's listing from its registry and adds it to the index. Throws on failure. */
  async fetchDep(dep: Dep): Promise<{ added: number; url: string; version: string }> {
    const t0 = Date.now();
    const got = await fetchListing(dep, this.http);
    if (this.closed) throw new Error('the run ended');
    const added = this.ingest(got.syms, got.containers);
    this.ledger?.append('libindex_fetch', { dep: depKey(dep), url: got.url, version: got.version, symbols: added, ms: Date.now() - t0 });
    return { added, url: got.url, version: got.version };
  }

  /** Adds symbols and marks their containers complete, so a miss there is a real miss. */
  ingest(syms: Sym[], containers: string[]): number {
    const added = this.store.add(syms);
    const langOf = new Map(syms.map((s) => [s.pkg, s.lang]));
    for (const c of containers) this.store.markLoaded(langOf.get(c) ?? syms[0]?.lang ?? '', c);
    return added;
  }

  /**
   * One language's answer and how sure it is: the query being a container itself is surest, then a name found in its
   * container, then a bare name found somewhere, then a miss, deeper containers outranking shallower ones.
   */
  private async resolve(lang: string, q: string): Promise<{ text: string; weight: number }> {
    const self = await this.membersOf(lang, q);
    if (self.length) {
      const header = this.store.inPkg(q, lang).find((r) => r.kind === 'header');
      return { text: render(`\`${q}\` (${lang}) contains:`, self, 60, header), weight: 3000 };
    }
    const hit = await this.checkPath(lang, q);
    if (hit) {
      const depth = hit.finding.container.length;
      return { text: formatFinding(hit.finding, hit.rest), weight: (hit.finding.status === 'found' ? 2000 : 0) + depth };
    }
    if (!/\.|::/.test(q)) {
      const rows = this.store.named(q, lang).filter((r) => r.kind !== 'header');
      if (rows.length) return { text: render(`\`${q}\` (${lang}) exists in:`, rows, 20), weight: 1000 };
    }
    return { text: '', weight: -1 };
  }

  /**
   * `a.b.C.d` or `a::b::c`: walks up to the closest container the index has members for and checks the next part in
   * it. `rest` is what lies below that part (unresolved). Null when no prefix is a known container.
   */
  async checkPath(lang: string, path: string): Promise<{ finding: Finding; rest: string } | null> {
    const parts = path.split(/\.|::/);
    for (let i = parts.length - 1; i >= 1; i--) {
      const start = indexOfPart(path, i);
      const container = path.slice(0, start - (path[start - 1] === ':' ? 2 : 1));
      if (!(await this.membersOf(lang, container)).length) continue;
      const finding = await this.check(lang, container, parts[i]);
      if (finding.status === 'unknown') return null;
      return { finding, rest: parts.slice(i + 1).join('.') };
    }
    // `Vec::pushh`, `ArrayList.addd`: the first part is a type, not a container path; try the containers named that,
    // and take the first that has the name, else the first that knows its members.
    if (parts.length < 2) return null;
    let miss: { finding: Finding; rest: string } | null = null;
    for (const c of this.containersNamed(lang, parts[0]).slice(0, 4)) {
      if (!(await this.membersOf(lang, c)).length) continue;
      const finding = await this.check(lang, c, parts[1]);
      const hit = { finding, rest: parts.slice(2).join('.') };
      if (finding.status === 'found') return hit;
      if (finding.status === 'missing') miss ??= hit;
    }
    return miss;
  }

  /** Containers whose last segment is `type` (`Vec` → `alloc::Vec`, `Observable` → `io.reactivex.Observable`). */
  containersNamed(lang: string, type: string): string[] {
    if (lang === 'java') {
      const rows = this.store.named(type, 'java').filter((r) => r.kind === 'class');
      // The project's dependencies before the JDK, then java.lang / java.util before the rest of the JDK.
      const rank = (r: Sym) => (r.src !== 'jdk' ? 0 : /^java\.(lang|util)$/.test(r.pkg) ? 1 : 2);
      return rows.sort((a, b) => rank(a) - rank(b)).map((r) => `${r.pkg}.${r.name}`);
    }
    const sep = lang === 'rust' ? '::' : '.';
    // The standard library first: `Vec` is `std::vec::Vec` before it is some crate's re-export (`syn::Vec`).
    const std = (p: string) => (/^(std|core|alloc)(::|\.|$)/.test(p) || (lang !== 'rust' && !p.includes('.')) ? 0 : 1);
    return this.store
      .packages(lang)
      .filter((p) => p === type || p.endsWith(`${sep}${type}`))
      .sort((a, b) => std(a) - std(b));
  }

  /** Full-text matches, fused with meaning matches when an embedder is configured. */
  private async fts(text: string, langs: string[]): Promise<string> {
    let rows = langs.flatMap((l) => this.store.search(text, 10, l));
    if (this.embedder) {
      try {
        // The newest rows first: the members this run just loaded are the likeliest answers.
        if ((await embedPending(this.store, this.embedder, 256, () => this.closed)) > 0) this.vecCache = null;
        const [qv] = await this.embedder.embed([text]);
        this.vecCache ??= this.store.vectors();
        const near = nearestIds(this.vecCache, qv, 40)
          .map((id) => this.store.byId(id))
          .filter((r): r is Sym & { id: number } => r !== null && langs.includes(r.lang))
          .slice(0, 20);
        const byId = new Map([...rows, ...near].map((r) => [r.id, r]));
        rows = fuse([rows.map((r) => r.id), near.map((r) => r.id)]).map((id) => byId.get(id)!);
      } catch (e) {
        this.ledger?.append('libindex_error', { stage: 'embed', message: e instanceof Error ? e.message : String(e) });
      }
    }
    rows = rows.slice(0, 12);
    return rows.length ? render(`Library index matches for "${text}":`, rows, 12) : '';
  }

  /** Embeds every symbol without a vector, in the background. Never throws. */
  async embedAll(): Promise<number> {
    if (!this.embedder) return 0;
    const t0 = Date.now();
    try {
      const n = await embedPending(this.store, this.embedder, Number.MAX_SAFE_INTEGER, () => this.closed);
      if (n) this.vecCache = null;
      if (!this.closed) this.ledger?.append('libindex_embed', { symbols: n, ms: Date.now() - t0 });
      return n;
    } catch (e) {
      if (!this.closed) this.ledger?.append('libindex_error', { stage: 'embed', message: e instanceof Error ? e.message : String(e) });
      return 0;
    }
  }

  private closed = false;

  close(): void {
    this.closed = true;
    this.store.close();
  }
}

/** Character offset where the i-th path part starts. */
function indexOfPart(q: string, i: number): number {
  let pos = 0;
  for (let k = 0; k < i; k++) {
    const m = q.slice(pos).match(/\.|::/);
    if (!m || m.index === undefined) return q.length;
    pos += m.index + m[0].length;
  }
  return pos;
}

function parseDefault(lang: string, out: string): Sym[] {
  return byLang(lang)?.parse?.(out) ?? [];
}

const line = (r: Sym) => {
  const sig = r.sig && r.sig !== r.name ? r.sig : `${r.kind} ${r.name}`;
  return `  ${r.kind === 'class' && !r.sig ? `${r.pkg}.${r.name}` : sig}`;
};

function render(title: string, rows: Sym[], max: number, header?: Sym): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const r of rows) {
    const l = line(r);
    if (seen.has(l)) continue;
    seen.add(l);
    lines.push(l);
  }
  const more = lines.length > max ? `\n  ... ${lines.length - max} more` : '';
  return `${title}${header ? `\n  ${header.sig}` : ''}\n${lines.slice(0, max).join('\n')}${more}`;
}

const srcNote = (rows: Sym[]) => {
  const s = rows.find((r) => r.src)?.src ?? '';
  const base = s.split('/').pop() ?? s;
  return base && base !== 'python' && base !== 'go doc' ? ` (${base})` : '';
};

/** A finding as text for the model. Only names that really exist are listed, with their signatures. */
export function formatFinding(f: Finding, rest = ''): string {
  const what = `\`${f.name}\``;
  if (f.status === 'found') {
    const head = `${what} exists in ${f.container}${srcNote(f.rows)}${rest ? ` (the index does not resolve \`.${rest}\` further)` : ''}:`;
    return `${head}\n${f.rows.slice(0, 12).map(line).join('\n')}`;
  }
  if (f.status === 'unknown') return '';
  const lines = [`${what} does not exist in ${f.container}${srcNote(f.near.flatMap((n) => n.rows))}.`];
  if (f.near.length) {
    lines.push('Closest names there:');
    for (const n of f.near) {
      const sigs = n.rows.filter((r) => r.sig).slice(0, 3).map((r) => r.sig);
      lines.push(`  ${n.name}${sigs.length ? ` — ${sigs.join('; ')}` : ''}`);
    }
  }
  if (f.elsewhere.length) {
    lines.push(`${what} does exist elsewhere: ${f.elsewhere.slice(0, 3).map((r) => (r.kind === 'class' ? `${r.pkg}.${r.name}` : `${r.pkg} — ${r.sig || r.name}`)).join('; ')}`);
  }
  return lines.join('\n');
}
