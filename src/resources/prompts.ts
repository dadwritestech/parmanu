import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { settingsHome } from '../config/settings';
import { parseFrontmatter } from '../context/files';
import { type DiscoverOpts, NAME } from './skills';

export interface PromptTemplate {
  name: string;
  description: string;
  /** Shown in the slash menu before the description, e.g. "<file>". */
  argumentHint: string;
  path: string;
  body: string;
}

/** .anu/prompts/*.md (trusted projects) wins over <parmanu home>/prompts/*.md, then packages'. The file name is the command. */
export function discoverPrompts(o: DiscoverOpts): { prompts: PromptTemplate[]; warnings: string[] } {
  const dirs: string[] = [];
  if (o.trusted) dirs.push(join(o.root, '.anu', 'prompts'));
  if (o.includeGlobal) dirs.push(join(settingsHome(o.env), 'prompts'));
  dirs.push(...(o.packagePrompts ?? []));
  const out = new Map<string, PromptTemplate>();
  const warnings: string[] = [];
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of [...new Bun.Glob('*.md').scanSync({ cwd: d })].sort()) {
      const path = join(d, f);
      const name = f.slice(0, -'.md'.length);
      if (!NAME.test(name)) {
        warnings.push(`Skipped prompt ${path}: the name "${name}" must be lowercase letters, digits and dashes.`);
        continue;
      }
      const { data, body } = parseFrontmatter(readFileSync(path, 'utf8'));
      const text = body.trim();
      const description = data.description || (text.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 60);
      if (!out.has(name)) out.set(name, { name, description, argumentHint: data['argument-hint'] ?? '', path, body: text });
    }
  }
  return { prompts: [...out.values()], warnings };
}

/** Splits what follows the command into arguments; "double" or 'single' quotes keep spaces. */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

const TOKEN = /\$\{@:(\d+)(?::(\d+))?\}|\$\{(\d+):-([^}]*)\}|\$ARGUMENTS|\$@|\$(\d)/g;

/**
 * $1..$9, $@ and $ARGUMENTS (all arguments), ${1:-default}, ${@:2} (from the 2nd on), ${@:2:1} (one, from the 2nd).
 * One pass, so an argument that contains "$2" is not expanded again.
 */
export function expandTemplate(body: string, args: string[]): string {
  return body.replace(TOKEN, (_m, from?: string, count?: string, idx?: string, def?: string, pos?: string) => {
    if (from !== undefined) {
      const start = Math.max(Number(from) - 1, 0);
      return args.slice(start, count === undefined ? undefined : start + Number(count)).join(' ');
    }
    if (idx !== undefined) return args[Number(idx) - 1] || (def ?? '');
    if (pos !== undefined) return args[Number(pos) - 1] ?? '';
    return args.join(' ');
  });
}
