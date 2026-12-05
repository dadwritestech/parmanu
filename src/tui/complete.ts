import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** One completion choice: what the menu shows and what replaces the token. */
export interface Item {
  label: string;
  detail?: string;
  value: string;
}

/**
 * How well query matches text: higher is better, -1 is no match. Every query character must appear in order;
 * a prefix match, matches at word starts, and consecutive matches score higher.
 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  if (t.startsWith(q)) return 1000 - t.length;
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    const at = t.indexOf(ch, ti);
    if (at < 0) return -1;
    score += at === prev + 1 ? 5 : 1;
    if (at === 0 || /[\/\\._\-\s]/.test(t[at - 1]!)) score += 3;
    prev = at;
    ti = at + 1;
  }
  return score - t.length / 100;
}

/** Items matching query, best first, at most limit. */
export function rank(items: Item[], query: string, limit = 8): Item[] {
  return items
    .map((it) => ({ it, s: fuzzyScore(query, it.label) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.it);
}

/** Slash commands matching the token ('/' + name prefix). */
export function slashItems(token: string, commands: Array<{ name: string; help: string }>): Item[] {
  if (!token.startsWith('/')) return [];
  const q = token.slice(1);
  const all = commands.map((c) => ({ label: `/${c.name}`, detail: c.help, value: `/${c.name} ` }));
  return q ? rank(all, q, 10).filter((i) => i.label.slice(1).startsWith(q[0]!)) : all;
}

/** The project's files (tracked and untracked, not ignored), forward slashes. Empty outside git. */
export function listFiles(root: string): string[] {
  const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) return [];
  return r.stdout.split('\n').filter(Boolean);
}

/** `@path` completion: project files fuzzy-matched against what follows the '@'. */
export function fileItems(token: string, files: string[]): Item[] {
  if (!token.startsWith('@')) return [];
  return rank(
    files.map((f) => ({ label: f, value: `@${f} ` })),
    token.slice(1),
  );
}

/** Tab completion of a path token against the file system, relative to root. Directories end with '/'. */
export function pathItems(token: string, root: string): Item[] {
  const norm = token.replace(/\\/g, '/');
  const slash = norm.lastIndexOf('/');
  const dirPart = slash >= 0 ? norm.slice(0, slash + 1) : '';
  const base = slash >= 0 ? norm.slice(slash + 1) : norm;
  const dir = join(root, dirPart || '.');
  if (!existsSync(dir)) return [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.startsWith(base) && (base.startsWith('.') || !n.startsWith('.')))
    .sort()
    .slice(0, 50)
    .map((n) => {
      let isDir = false;
      try {
        isDir = statSync(join(dir, n)).isDirectory();
      } catch {
        // unreadable: offer it as a file
      }
      const v = dirPart + n + (isDir ? '/' : '');
      return { label: v, value: isDir ? v : `${v} ` };
    });
}

/** The longest prefix all values share; Tab inserts it when there are several choices. */
export function commonPrefix(values: string[]): string {
  if (!values.length) return '';
  let p = values[0]!;
  for (const v of values.slice(1)) while (!v.startsWith(p)) p = p.slice(0, -1);
  return p;
}
