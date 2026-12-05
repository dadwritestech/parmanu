import { Database } from 'bun:sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

/** One library symbol: a package, a class or type in a package, or a member of a class/type/module. */
export interface Sym {
  lang: string;
  /** Where the name lives: a package (`io.reactivex.functions`), a class (`io.reactivex.Observable`), a crate, a module. */
  pkg: string;
  name: string;
  kind: string;
  sig: string;
  /** The jar, file or URL the symbol was read from. */
  src: string;
}

const SCHEMA_VERSION = '1';

/**
 * The library index's on-disk store: one SQLite file per environment (sandbox image or project), so it is built once
 * and reused across runs. `loaded` marks the packages whose members have been read (members load lazily).
 */
export class Store {
  readonly db: Database;

  constructor(readonly path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = Store.open(path);
  }

  private static open(path: string): Database {
    let db = new Database(path, { create: true });
    try {
      const v = db.query("SELECT v FROM meta WHERE k = 'schema'").get() as { v: string } | null;
      if (v && v.v !== SCHEMA_VERSION) throw new Error('old schema');
    } catch (e) {
      if (!(e instanceof Error) || !/no such table/.test(e.message)) {
        // A store from another schema version, or a corrupt file: rebuild it.
        db.close();
        if (path !== ':memory:') rmSync(path, { force: true });
        db = new Database(path, { create: true });
      }
    }
    db.run('PRAGMA journal_mode = WAL');
    db.run('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)');
    db.run(`CREATE TABLE IF NOT EXISTS symbols (
      id INTEGER PRIMARY KEY, lang TEXT, pkg TEXT, name TEXT, kind TEXT, sig TEXT, src TEXT,
      UNIQUE(lang, pkg, name, sig))`);
    db.run('CREATE INDEX IF NOT EXISTS sym_pkg ON symbols(lang, pkg)');
    db.run('CREATE INDEX IF NOT EXISTS sym_name ON symbols(name)');
    db.run('CREATE VIRTUAL TABLE IF NOT EXISTS sym_fts USING fts5(pkg, name, sig, content=symbols, content_rowid=id)');
    db.run('CREATE TABLE IF NOT EXISTS loaded (lang TEXT, pkg TEXT, PRIMARY KEY(lang, pkg))');
    db.run('CREATE TABLE IF NOT EXISTS declined (dep TEXT PRIMARY KEY)');
    db.run('CREATE TABLE IF NOT EXISTS vectors (id INTEGER PRIMARY KEY, vec BLOB)');
    db.run("INSERT OR REPLACE INTO meta VALUES ('schema', ?)", [SCHEMA_VERSION]);
    return db;
  }

  get(k: string): string | null {
    return (this.db.query('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | null)?.v ?? null;
  }

  set(k: string, v: string): void {
    this.db.run('INSERT OR REPLACE INTO meta VALUES (?, ?)', [k, v]);
  }

  add(syms: Sym[]): number {
    const ins = this.db.prepare('INSERT OR IGNORE INTO symbols (lang, pkg, name, kind, sig, src) VALUES (?, ?, ?, ?, ?, ?)');
    const fts = this.db.prepare('INSERT INTO sym_fts (rowid, pkg, name, sig) VALUES (?, ?, ?, ?)');
    let n = 0;
    this.db.transaction(() => {
      for (const s of syms) {
        const r = ins.run(s.lang, s.pkg, s.name, s.kind, s.sig, s.src);
        if (r.changes) {
          fts.run(Number(r.lastInsertRowid), s.pkg.replace(/[.:/]+/g, ' '), splitWords(s.name), s.sig);
          n++;
        }
      }
    })();
    return n;
  }

  markLoaded(lang: string, pkg: string): void {
    this.db.run('INSERT OR IGNORE INTO loaded VALUES (?, ?)', [lang, pkg]);
  }

  isLoaded(lang: string, pkg: string): boolean {
    return this.db.query('SELECT 1 FROM loaded WHERE lang = ? AND pkg = ?').get(lang, pkg) !== null;
  }

  /** Every symbol directly in `pkg` (the members of a class, or the classes of a package). */
  inPkg(pkg: string, lang?: string): (Sym & { id: number })[] {
    return (lang
      ? this.db.query('SELECT * FROM symbols WHERE pkg = ? AND lang = ?').all(pkg, lang)
      : this.db.query('SELECT * FROM symbols WHERE pkg = ?').all(pkg)) as (Sym & { id: number })[];
  }

  /** Symbols with exactly this name, anywhere. */
  named(name: string, lang?: string): (Sym & { id: number })[] {
    return (lang
      ? this.db.query('SELECT * FROM symbols WHERE name = ? AND lang = ? LIMIT 50').all(name, lang)
      : this.db.query('SELECT * FROM symbols WHERE name = ? LIMIT 50').all(name)) as (Sym & { id: number })[];
  }

  /** The distinct package names of a language (for "did you mean" on a missing package or module). */
  packages(lang: string): string[] {
    return (this.db.query('SELECT DISTINCT pkg FROM symbols WHERE lang = ?').all(lang) as { pkg: string }[]).map((r) => r.pkg);
  }

  count(lang?: string): number {
    const r = (lang
      ? this.db.query('SELECT count(*) AS n FROM symbols WHERE lang = ?').get(lang)
      : this.db.query('SELECT count(*) AS n FROM symbols').get()) as { n: number };
    return r.n;
  }

  /** Full-text search over package, name (split into words) and signature. */
  search(text: string, limit = 10, lang?: string): (Sym & { id: number })[] {
    const words = text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
    if (!words.length) return [];
    const q = words.map((w) => `"${w}"*`).join(' OR ');
    const sql = `SELECT s.* FROM sym_fts f JOIN symbols s ON s.id = f.rowid WHERE sym_fts MATCH ?${lang ? ' AND s.lang = ?' : ''} ORDER BY bm25(sym_fts, 1.0, 4.0, 1.0) LIMIT ?`;
    return (lang ? this.db.query(sql).all(q, lang, limit) : this.db.query(sql).all(q, limit)) as (Sym & { id: number })[];
  }

  byId(id: number): (Sym & { id: number }) | null {
    return this.db.query('SELECT * FROM symbols WHERE id = ?').get(id) as (Sym & { id: number }) | null;
  }

  /** Is any symbol of `lang` read from a source matching the SQL LIKE pattern (a jar path, a fetched URL)? */
  hasSrc(lang: string, like: string): boolean {
    return this.db.query('SELECT 1 FROM symbols WHERE lang = ? AND src LIKE ? LIMIT 1').get(lang, like) !== null;
  }

  decline(dep: string): void {
    this.db.run('INSERT OR IGNORE INTO declined VALUES (?)', [dep]);
  }

  declinedDep(dep: string): boolean {
    return this.db.query('SELECT 1 FROM declined WHERE dep = ?').get(dep) !== null;
  }

  /** Symbol ids that have no embedding yet, newest-loaded members first (the ones the run is actually using). */
  unembedded(limit: number): (Sym & { id: number })[] {
    return this.db
      .query("SELECT s.* FROM symbols s LEFT JOIN vectors v ON v.id = s.id WHERE v.id IS NULL AND s.kind NOT IN ('package', 'header') ORDER BY s.id DESC LIMIT ?")
      .all(limit) as (Sym & { id: number })[];
  }

  putVector(id: number, vec: Float32Array): void {
    this.db.run('INSERT OR REPLACE INTO vectors VALUES (?, ?)', [id, new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength)]);
  }

  vectors(): { id: number; vec: Float32Array }[] {
    return (this.db.query('SELECT id, vec FROM vectors').all() as { id: number; vec: Uint8Array }[]).map((r) => ({
      id: r.id,
      vec: new Float32Array(r.vec.buffer.slice(r.vec.byteOffset, r.vec.byteOffset + r.vec.byteLength)),
    }));
  }

  /** Empties the index (names, loaded packages, vectors, declined fetches); the next warm starts over. */
  clear(): void {
    this.db.run("INSERT INTO sym_fts(sym_fts) VALUES('delete-all')");
    for (const t of ['symbols', 'loaded', 'declined', 'vectors']) this.db.run(`DELETE FROM ${t}`);
    this.db.run("DELETE FROM meta WHERE k != 'schema'");
  }

  close(): void {
    this.db.close();
  }
}

/** `combineLatest` → `combine latest combineLatest`, so a full-text query for "combine" finds it. */
export function splitWords(name: string): string {
  const parts = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
  return parts === name.toLowerCase() ? name : `${parts} ${name}`;
}
