import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

/** A hook settings file from a package, and the directory its commands' ${CLAUDE_PLUGIN_ROOT} stands for. */
export interface PackageHookFile {
  path: string;
  pluginRoot: string;
}

/** What one package brings, as paths parmanu's own discovery already knows how to read. */
export interface PackageResources {
  name: string;
  dir: string;
  /** "claude-plugin": a Claude Code plugin (.claude-plugin/plugin.json); "parmanu": a parmanu or pi package. */
  kind: 'parmanu' | 'claude-plugin';
  /** Folders of <name>/SKILL.md. */
  skills: string[];
  /** Folders of <name>.md prompt templates (a plugin's commands/). */
  prompts: string[];
  /** Extension files, or folders of them. */
  extensions: string[];
  /** Folders of <name>.json themes. */
  themes: string[];
  hooks: PackageHookFile[];
  /** A plugin's agents/ folders; parmanu reads them once it has subagents. */
  agents: string[];
  warnings: string[];
}

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const readJson = (p: string, warnings: string[]): Record<string, unknown> | null => {
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    if (j && typeof j === 'object' && !Array.isArray(j)) return j as Record<string, unknown>;
    warnings.push(`${p}: expected a JSON object`);
  } catch (e) {
    warnings.push(`${p}: not valid JSON (${(e as Error).message})`);
  }
  return null;
};

/** A manifest field that names paths: one string or a list of them, relative to the package. */
const pathsOf = (v: unknown): string[] | undefined => {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v as string[];
  return undefined;
};

/** The paths that exist, resolved inside the package. */
const existing = (dir: string, paths: string[]): string[] => paths.map((p) => resolve(dir, p)).filter((p) => existsSync(p));

/** A package name for files and menus: the npm scope dropped, anything but letters, digits, . _ - made a dash. */
export function cleanName(s: string): string {
  return (s.split('/').pop() ?? s).replace(/[^\w.-]+/g, '-').replace(/^[-.]+|-+$/g, '') || 'package';
}

/**
 * Reads what a package directory holds. A Claude Code plugin (.claude-plugin/plugin.json) brings commands/ as prompt
 * templates, skills/, agents/ and hooks/hooks.json, or the paths its plugin.json names. A parmanu or pi package names its
 * folders under a "parmanu" (or "pi") key in package.json, or uses extensions/ skills/ prompts/ themes/.
 */
export function packageResources(dir: string): PackageResources {
  const warnings: string[] = [];
  const res: PackageResources = { name: cleanName(basename(dir)), dir, kind: 'parmanu', skills: [], prompts: [], extensions: [], themes: [], hooks: [], agents: [], warnings };
  if (!isDir(dir)) {
    warnings.push(`package ${dir}: the directory is missing`);
    return res;
  }
  const pluginJson = join(dir, '.claude-plugin', 'plugin.json');
  if (existsSync(pluginJson)) {
    const pj = readJson(pluginJson, warnings) ?? {};
    res.kind = 'claude-plugin';
    if (typeof pj.name === 'string' && pj.name.trim()) res.name = cleanName(pj.name.trim());
    res.prompts = existing(dir, pathsOf(pj.commands) ?? ['commands']).filter(isDir);
    res.skills = existing(dir, pathsOf(pj.skills) ?? ['skills']).filter(isDir);
    res.agents = existing(dir, pathsOf(pj.agents) ?? ['agents']).filter(isDir);
    if (pj.hooks !== undefined && pathsOf(pj.hooks) === undefined) warnings.push(`${pluginJson}: inline "hooks" are not read; put them in a file`);
    res.hooks = existing(dir, pathsOf(pj.hooks) ?? ['hooks/hooks.json']).map((path) => ({ path, pluginRoot: dir }));
    return res;
  }
  const pkgJson = join(dir, 'package.json');
  const pkg = existsSync(pkgJson) ? readJson(pkgJson, warnings) : null;
  if (pkg && typeof pkg.name === 'string' && pkg.name.trim()) res.name = cleanName(pkg.name.trim());
  const spec = (pkg?.parmanu ?? pkg?.anu ?? pkg?.pi) as Record<string, unknown> | undefined;
  const field = (k: 'extensions' | 'skills' | 'prompts' | 'themes'): string[] => {
    const named = spec && typeof spec === 'object' ? pathsOf(spec[k]) : undefined;
    return named ? existing(dir, named) : existing(dir, [k]);
  };
  res.extensions = field('extensions');
  res.skills = field('skills').filter(isDir);
  res.prompts = field('prompts').filter(isDir);
  res.themes = field('themes').filter(isDir);
  const hooks = join(dir, 'hooks', 'hooks.json');
  if (existsSync(hooks)) res.hooks = [{ path: hooks, pluginRoot: dir }];
  return res;
}

/** Whether the package brought anything parmanu reads. */
export function isEmpty(r: PackageResources): boolean {
  return !r.skills.length && !r.prompts.length && !r.extensions.length && !r.themes.length && !r.hooks.length && !r.agents.length;
}

/** One line for `anu list`: what the package brings. */
export function summary(r: PackageResources): string {
  const parts: string[] = [];
  const n = (k: string, xs: unknown[]) => xs.length && parts.push(`${k} ${xs.length}`);
  n('skills', r.skills);
  n('prompts', r.prompts);
  n('extensions', r.extensions);
  n('themes', r.themes);
  n('hooks', r.hooks);
  n('agents', r.agents);
  return parts.length ? parts.join(', ') : 'nothing parmanu reads';
}
