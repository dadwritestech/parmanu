import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { settingsHome } from '../config/settings';

export type MemoryScope = 'project' | 'local' | 'user';

type Env = Record<string, string | undefined>;

export const MEMORY_SCOPES: Array<{ scope: MemoryScope; label: string }> = [
  { scope: 'project', label: 'Project memory (AGENTS.md, shared with the team)' },
  { scope: 'local', label: 'Local memory (AGENTS.local.md, only you, kept out of git)' },
  { scope: 'user', label: 'User memory (~/.anu/AGENTS.md, every project)' },
];

/** The scope's file: an existing AGENTS or CLAUDE file wins; AGENTS when there is neither. */
export function memoryPath(scope: MemoryScope, root: string, env: Env): string {
  const pick = (dir: string, names: string[]) => names.map((n) => join(dir, n)).find((p) => existsSync(p)) ?? join(dir, names[0]!);
  if (scope === 'user') return join(settingsHome(env), 'AGENTS.md');
  if (scope === 'local') return pick(root, ['AGENTS.local.md', 'CLAUDE.local.md']);
  return pick(root, ['AGENTS.md', 'CLAUDE.md']);
}

/** Appends "- text" to the scope's file, in the file's own line endings; returns the path. */
export function remember(scope: MemoryScope, text: string, root: string, env: Env): string {
  const line = text.trim().replace(/\s*\r?\n\s*/g, ' ');
  if (!line) throw new Error('Nothing to remember.');
  const path = memoryPath(scope, root, env);
  mkdirSync(dirname(path), { recursive: true });
  const before = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  appendFileSync(path, `${before && !before.endsWith('\n') ? eol : ''}- ${line}${eol}`);
  if (scope === 'local') excludeFromGit(root, basename(path));
  return path;
}

/** A local memory file goes in .git/info/exclude, so it is never committed and .gitignore stays as it is. */
function excludeFromGit(root: string, name: string): void {
  if (!statSync(join(root, '.git'), { throwIfNoEntry: false })?.isDirectory()) return;
  const info = join(root, '.git', 'info');
  mkdirSync(info, { recursive: true });
  const file = join(info, 'exclude');
  const cur = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (cur.split(/\r?\n/).includes(`/${name}`)) return;
  appendFileSync(file, `${cur && !cur.endsWith('\n') ? '\n' : ''}/${name}\n`);
}
