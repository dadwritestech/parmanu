import { homedir } from 'node:os';
import { resolve } from 'node:path';

/** One permission rule as Claude Code writes them: "Bash", "Bash(npm test *)", "Edit(src/**)", "mcp__github". */
export interface Rule {
  /** The tool name the rule names: Claude Code's ("Bash", "Edit", "Read") or a parmanu or extension tool's own. */
  tool: string;
  /** What is inside the parentheses: a command pattern for Bash, a path pattern for file tools. */
  spec?: string;
  /** The rule as written, shown by /permissions. */
  text: string;
  /** The settings file it came from, or "session". */
  source: string;
}

/** "Bash(npm test *)" → { tool: "Bash", spec: "npm test *" }; null when it is not a rule. "Bash(*)" is the same as "Bash". */
export function parseRule(text: string, source: string): Rule | null {
  const m = /^\s*([A-Za-z0-9_.-]+)\s*(?:\(([\s\S]*)\))?\s*$/.exec(text);
  if (!m) return null;
  const spec = m[2]?.trim();
  return { tool: m[1]!, ...(spec && spec !== '*' ? { spec } : {}), text: text.trim(), source };
}

/** How rules see each parmanu tool: the names a rule may use for it, and the argument its parentheses match. */
const KINDS: Record<string, { names: string[]; arg?: 'cmd' | 'path' | 'url' | 'query' }> = {
  bash: { names: ['Bash'], arg: 'cmd' },
  bash_background: { names: ['Bash'], arg: 'cmd' },
  set_check: { names: ['Bash'], arg: 'cmd' },
  baseline: { names: ['Bash'], arg: 'cmd' },
  write: { names: ['Edit', 'Write'], arg: 'path' },
  edit: { names: ['Edit'], arg: 'path' },
  read: { names: ['Read'], arg: 'path' },
  glob: { names: ['Read', 'Glob'], arg: 'path' },
  grep: { names: ['Read', 'Grep'], arg: 'path' },
  notebook_read: { names: ['Read'], arg: 'path' },
  notebook_edit: { names: ['NotebookEdit', 'Edit'], arg: 'path' },
  web_fetch: { names: ['WebFetch'], arg: 'url' },
  web_search: { names: ['WebSearch'], arg: 'query' },
  lsp: { names: ['LSP'], arg: 'path' },
  browser: { names: ['Browser'], arg: 'url' },
};

/** The tools that change files, which acceptEdits mode lets run. */
export const EDIT_TOOLS = ['write', 'edit', 'notebook_edit'];

/** Read-only tools that still ask first (as in Claude Code): they reach the network. */
export const ASK_FIRST = ['web_fetch', 'web_search'];

/** A URL's host, lower case, or '' when it is not a URL. */
export function urlHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** "domain:x.dev" against a URL: x.dev and its subdomains; "domain:*.x.dev" only the subdomains. */
export function matchDomain(spec: string, url: string): boolean {
  const host = urlHost(url);
  const d = spec.slice('domain:'.length).trim().toLowerCase();
  if (!host || !d) return false;
  if (d.startsWith('*.')) return host.endsWith(d.slice(1));
  return host === d || host.endsWith(`.${d}`);
}

/** Claude Code's name for a parmanu tool (Bash, Edit, Read, …), or the tool's own name. */
export function ruleName(tool: string): string {
  return KINDS[tool]?.names[0] ?? tool;
}

/** The command or path a call's rule parentheses are matched against, if the tool has one. */
export function subject(tool: string, args: Record<string, unknown>): string | undefined {
  const arg = KINDS[tool]?.arg;
  const v = arg ? args[arg] : undefined;
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** The parts of a shell command joined by &&, ||, ;, | or a new line; each must pass on its own. */
export function commandParts(cmd: string): string[] {
  return cmd
    .split(/\s*(?:&&|\|\||;|\||\n)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
}

const escape = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');

/** A Bash rule's pattern against one command: "npm run test:*" is a prefix, "git diff *" a wildcard (bare "git diff" too). */
export function matchCommand(spec: string, cmd: string): boolean {
  if (spec.endsWith(':*')) {
    const p = spec.slice(0, -2).trim();
    return cmd === p || cmd.startsWith(`${p} `);
  }
  let src = escape(spec).replaceAll('*', '.*').replaceAll('?', '.');
  if (src.endsWith(' .*')) src = `${src.slice(0, -3)}(?: .*)?`;
  return new RegExp(`^${src}$`, 's').test(cmd);
}

/** A gitignore-style path pattern as a regex over forward-slash paths: ** crosses folders, * and ? do not. */
function globRegex(pattern: string, caseless: boolean): RegExp {
  let src = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '*' && pattern[i + 1] === '*') {
      const slash = pattern[i + 2] === '/';
      src += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') src += '[^/]*';
    else if (c === '?') src += '[^/]';
    else src += escape(c);
  }
  return new RegExp(`^${src}$`, caseless ? 'i' : '');
}

const fwd = (p: string) => p.replaceAll('\\', '/');

/**
 * A file rule's pattern against a path, both resolved against the project root: "//abs/path" is absolute, "~/x" is in
 * the home folder, "/x" and "./x" are at the project root, and a pattern with no slash ("*.env") matches at any depth.
 * A pattern ending in "/" covers everything below that folder.
 */
export function matchPath(spec: string, path: string, root: string, home = homedir()): boolean {
  let p = spec;
  if (p.startsWith('//')) p = p.slice(1);
  else if (p.startsWith('~/')) p = `${fwd(resolve(home))}/${p.slice(2)}`;
  else if (p.startsWith('/')) p = `${fwd(root)}${p}`;
  else if (p.startsWith('./')) p = `${fwd(root)}/${p.slice(2)}`;
  else if (!p.includes('/')) p = `${fwd(root)}/**/${p}`;
  else p = `${fwd(root)}/${p}`;
  if (p.endsWith('/')) p += '**';
  const file = fwd(resolve(root, path));
  return globRegex(p.replace(/\/{2,}/g, '/'), process.platform === 'win32').test(file);
}

/** Whether a rule names this tool: by Claude Code's name or the tool's own; "mcp__server" covers each of its tools. */
export function namesTool(rule: Rule, tool: string): boolean {
  if (rule.tool === tool || KINDS[tool]?.names.includes(rule.tool)) return true;
  return rule.tool.startsWith('mcp__') && tool.startsWith(`${rule.tool}__`);
}

/**
 * Whether a rule covers one call. A rule with no parentheses covers every call of its tool. For a Bash command made of
 * several parts, `every` asks that each part match (allow rules); otherwise one part is enough (deny and ask rules).
 */
export function matchRule(rule: Rule, tool: string, args: Record<string, unknown>, root: string, every: boolean): boolean {
  if (!namesTool(rule, tool)) return false;
  if (!rule.spec) return true;
  const s = subject(tool, args);
  if (s === undefined) return false;
  if (KINDS[tool]?.arg === 'cmd') {
    // A wildcard must not reach across "&&" or "|": a command of several parts is matched part by part only.
    const parts = commandParts(s);
    if (parts.length <= 1) return matchCommand(rule.spec, s);
    return every ? parts.length > 0 && parts.every((p) => matchCommand(rule.spec!, p)) : parts.some((p) => matchCommand(rule.spec!, p));
  }
  // WebFetch(domain:x.dev) names a site; WebFetch(https://x.dev/docs/*) and WebSearch(bun *) are wildcards.
  if (KINDS[tool]?.arg === 'url' && rule.spec.startsWith('domain:')) return matchDomain(rule.spec, s);
  if (KINDS[tool]?.arg === 'url' || KINDS[tool]?.arg === 'query') return matchCommand(rule.spec, s);
  return matchPath(rule.spec, s, root);
}
