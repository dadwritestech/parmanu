import { extname } from 'node:path';

/** A language server parmanu can start: the command, the LSP languageId of its files, and how to install it. */
export interface ServerDef {
  name: string;
  command: string[];
  langId: string;
  install: string;
}

const TS: ServerDef = { name: 'typescript-language-server', command: ['typescript-language-server', '--stdio'], langId: '', install: 'npm install -g typescript-language-server typescript' };
const PYRIGHT: ServerDef = { name: 'pyright', command: ['pyright-langserver', '--stdio'], langId: 'python', install: 'npm install -g pyright' };
const PYLSP: ServerDef = { name: 'pylsp', command: ['pylsp'], langId: 'python', install: 'pip install python-lsp-server' };
const RUST: ServerDef = { name: 'rust-analyzer', command: ['rust-analyzer'], langId: 'rust', install: 'rustup component add rust-analyzer' };
const GO: ServerDef = { name: 'gopls', command: ['gopls'], langId: 'go', install: 'go install golang.org/x/tools/gopls@latest' };

const LANG_IDS: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescriptreact',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascriptreact',
  py: 'python',
  rs: 'rust',
  go: 'go',
};

/** The servers for each extension, best first: the first one found on PATH is used. */
export const DEFAULT_SERVERS: Record<string, ServerDef[]> = {
  ...Object.fromEntries(['ts', 'mts', 'cts', 'tsx', 'js', 'mjs', 'cjs', 'jsx'].map((e) => [e, [TS]])),
  py: [PYRIGHT, PYLSP],
  rs: [RUST],
  go: [GO],
};

/** The LSP languageId of a file, from its extension (the extension itself when parmanu does not know it). */
export function languageId(path: string): string {
  const ext = extname(path).slice(1).toLowerCase();
  return LANG_IDS[ext] ?? ext;
}

/**
 * ANU_LSP_SERVERS: JSON from an extension to a command, e.g. {"py":["pylsp"],"lua":["lua-language-server"]}.
 * Bad JSON or a bad entry is an error, so a typo is not silently ignored.
 */
export function parseServers(raw: string | undefined): Record<string, string[]> {
  if (!raw?.trim()) return {};
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch (e) {
    throw new Error(`ANU_LSP_SERVERS is not valid JSON (${(e as Error).message})`);
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('ANU_LSP_SERVERS must be a JSON object from extension to command');
  const out: Record<string, string[]> = {};
  for (const [ext, cmd] of Object.entries(o as Record<string, unknown>)) {
    if (!Array.isArray(cmd) || cmd.length === 0 || !cmd.every((c) => typeof c === 'string' && c)) {
      throw new Error(`ANU_LSP_SERVERS.${ext} must be a non-empty array of strings, e.g. ["pylsp"]`);
    }
    out[ext.replace(/^\./, '').toLowerCase()] = cmd as string[];
  }
  return out;
}

export type Which = (cmd: string) => string | null;

export type Pick =
  | { kind: 'found'; def: ServerDef; bin: string }
  | { kind: 'missing'; langId: string; candidates: ServerDef[] }
  | { kind: 'none'; ext: string };

/** The server for a file: a configured one first, then the defaults; found means its command is on PATH. */
export function serverFor(path: string, overrides: Record<string, string[]>, which: Which = (c) => Bun.which(c)): Pick {
  const ext = extname(path).slice(1).toLowerCase();
  const langId = languageId(path);
  const own = overrides[ext];
  const list = own ? [{ name: own[0]!, command: own, langId, install: `check the command in ANU_LSP_SERVERS.${ext}` }] : (DEFAULT_SERVERS[ext] ?? []);
  if (list.length === 0) return { kind: 'none', ext };
  for (const def of list) {
    const bin = which(def.command[0]!);
    if (bin) return { kind: 'found', def: { ...def, langId }, bin };
  }
  return { kind: 'missing', langId, candidates: list };
}
