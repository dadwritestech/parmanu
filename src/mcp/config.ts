import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One MCP server: a command parmanu starts (stdio), or a URL it posts to (streamable HTTP). */
export type McpServerConfig =
  | { name: string; type: 'stdio'; command: string; args: string[]; env: Record<string, string>; source: string }
  | { name: string; type: 'http'; url: string; headers: Record<string, string>; source: string };

export interface McpConfigOptions {
  root: string;
  /** ANU_HOME: its mcp.json holds the user's servers. */
  parmanuHome: string;
  /** Whether the project is trusted: an untrusted project's servers are not started (they run commands). */
  trusted: boolean;
  includeGlobal: boolean;
  /** --mcp-config files, read last. */
  extra?: string[];
  env: Record<string, string | undefined>;
}

/** "${VAR}" and "${VAR:-default}" take their value from the environment, as in Claude Code's .mcp.json. */
export function expandVars(s: string, env: Record<string, string | undefined>, missing: Set<string>): string {
  return s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, dflt: string | undefined) => {
    const v = env[name];
    if (v !== undefined && v !== '') return v;
    if (dflt !== undefined) return dflt;
    missing.add(name);
    return '';
  });
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function stringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
  }
  return out;
}

/** The servers in one file's "mcpServers" object; a bad entry is skipped with a warning. */
export function parseMcpFile(text: string, source: string, env: Record<string, string | undefined>, warn: (w: string) => void): McpServerConfig[] {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch (e) {
    warn(`${source}: not JSON (${(e as Error).message}); its MCP servers are skipped.`);
    return [];
  }
  const servers = (j as { mcpServers?: unknown } | null)?.mcpServers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return [];
  const out: McpServerConfig[] = [];
  for (const [name, raw] of Object.entries(servers as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      warn(`${source}: MCP server name "${name}" may only use letters, digits, _ and -; skipped.`);
      continue;
    }
    const s = (raw ?? {}) as Record<string, unknown>;
    const missing = new Set<string>();
    const x = (v: string) => expandVars(v, env, missing);
    const type = typeof s.type === 'string' ? s.type : typeof s.url === 'string' ? 'http' : 'stdio';
    if (type === 'stdio' && typeof s.command === 'string' && s.command.trim()) {
      const e = stringMap(s.env);
      for (const k of Object.keys(e)) e[k] = x(e[k]!);
      out.push({ name, type: 'stdio', command: x(s.command), args: strings(s.args).map(x), env: e, source });
    } else if ((type === 'http' || type === 'streamable-http') && typeof s.url === 'string') {
      const h = stringMap(s.headers);
      for (const k of Object.keys(h)) h[k] = x(h[k]!);
      out.push({ name, type: 'http', url: x(s.url), headers: h, source });
    } else if (type === 'sse') {
      warn(`${source}: MCP server "${name}" uses the old SSE transport, which parmanu does not support; use its streamable HTTP URL.`);
      continue;
    } else {
      warn(`${source}: MCP server "${name}" needs a "command" (stdio) or a "url" (http); skipped.`);
      continue;
    }
    if (missing.size) warn(`${source}: MCP server "${name}" uses unset variables: ${[...missing].join(', ')}.`);
  }
  return out;
}

/**
 * The MCP servers to start: the user's (ANU_HOME/mcp.json), then the project's (.mcp.json, Claude Code's file, and
 * .anu/mcp.json), then --mcp-config files. A later file's server replaces an earlier one with the same name, so
 * .anu wins over Claude Code's file.
 */
export function readMcpConfig(o: McpConfigOptions): { servers: McpServerConfig[]; warnings: string[] } {
  const warnings: string[] = [];
  const files: string[] = [];
  if (o.includeGlobal) files.push(join(o.parmanuHome, 'mcp.json'));
  const project = [join(o.root, '.mcp.json'), join(o.root, '.anu', 'mcp.json')].filter((f) => existsSync(f));
  if (o.trusted) files.push(...project);
  else if (project.length) warnings.push(`This project has MCP servers (${project.join(', ')}); trust it (anu trust) to start them.`);
  files.push(...(o.extra ?? []));
  const byName = new Map<string, McpServerConfig>();
  for (const f of files) {
    if (!existsSync(f)) {
      if (o.extra?.includes(f)) warnings.push(`MCP config not found: ${f}`);
      continue;
    }
    for (const s of parseMcpFile(readFileSync(f, 'utf8'), f, o.env, (w) => warnings.push(w))) byName.set(s.name, s);
  }
  return { servers: [...byName.values()], warnings };
}
