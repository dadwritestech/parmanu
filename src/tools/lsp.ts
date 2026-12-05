import { readFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolHooks } from '../ext/types';
import { type Diagnostic, LspError, type LspManager, type Range } from '../lsp/manager';
import { ToolError, norm, resolveInRoot, type Tool } from './types';

const OPS = ['definition', 'references', 'hover', 'symbols', 'diagnostics'];
const MAX_LINES = 50;
const KINDS = ['', 'file', 'module', 'namespace', 'package', 'class', 'method', 'property', 'field', 'constructor', 'enum', 'interface', 'function', 'variable', 'constant', 'string', 'number', 'boolean', 'array', 'object', 'key', 'null', 'enum member', 'struct', 'event', 'operator', 'type parameter'];
const SEVERITY = ['', 'error', 'warning', 'info', 'hint'];

interface Location {
  uri: string;
  range: Range;
}
interface LocationLink {
  targetUri: string;
  targetRange: Range;
  targetSelectionRange?: Range;
}
interface Symbol {
  name: string;
  kind: number;
  range?: Range;
  selectionRange?: Range;
  location?: Location;
  children?: Symbol[];
}

const pathOf = (uri: string) => {
  try {
    return fileURLToPath(uri);
  } catch {
    return uri;
  }
};

/** A path as the model sees it: relative inside the project, absolute outside it. */
function show(root: string, abs: string): string {
  const r = relative(root, abs);
  return norm(r && !r.startsWith('..') && !isAbsolute(r) ? r : abs);
}

/** Reads each file once per call; a line is trimmed and cut, so a result stays short. */
function lineReader() {
  const cache = new Map<string, string[]>();
  return (abs: string, line: number) => {
    let lines = cache.get(abs);
    if (!lines) {
      try {
        lines = readFileSync(abs, 'utf8').split(/\r?\n/);
      } catch {
        lines = [];
      }
      cache.set(abs, lines);
    }
    return (lines[line] ?? '').trim().slice(0, 160);
  };
}

function locations(v: unknown): Location[] {
  const list = (v == null ? [] : Array.isArray(v) ? v : [v]) as Array<Location | LocationLink>;
  return list
    .map((l) => ('targetUri' in l ? { uri: l.targetUri, range: l.targetSelectionRange ?? l.targetRange } : l))
    .filter((l) => l?.uri && l.range);
}

function capped(lines: string[], what: string): string {
  if (lines.length <= MAX_LINES) return lines.join('\n');
  return [...lines.slice(0, MAX_LINES), `… ${lines.length - MAX_LINES} more ${what}`].join('\n');
}

function hoverText(v: unknown): string {
  const c = (v as { contents?: unknown } | null)?.contents;
  const one = (x: unknown) => (typeof x === 'string' ? x : x && typeof x === 'object' && 'value' in x ? String((x as { value: unknown }).value) : '');
  const text = (Array.isArray(c) ? c.map(one) : [one(c)]).filter(Boolean).join('\n\n').trim();
  return text.length > 3_000 ? `${text.slice(0, 3_000)}…` : text;
}

function symbolLines(list: Symbol[], root: string, depth = 0): string[] {
  return list.flatMap((s) => {
    const at = s.location ? `${show(root, pathOf(s.location.uri))}:${s.location.range.start.line + 1}` : `line ${((s.selectionRange ?? s.range)?.start.line ?? 0) + 1}`;
    return [`${'  '.repeat(depth)}${KINDS[s.kind] ?? 'symbol'} ${s.name}  ${at}`, ...symbolLines(s.children ?? [], root, depth + 1)];
  });
}

/** Diagnostics as `path:line:col: severity: message [source code]`, 1-based. */
export function diagnosticLines(diags: Diagnostic[], shown: string): string[] {
  return diags.map((d) => {
    const src = d.source ? ` [${d.source}${d.code !== undefined ? ` ${d.code}` : ''}]` : '';
    return `${shown}:${d.range.start.line + 1}:${d.range.start.character + 1}: ${SEVERITY[d.severity ?? 1] ?? 'error'}: ${d.message.replace(/\s*\n\s*/g, ' ')}${src}`;
  });
}

/** The 0-based position from line (1-based) and character (1-based) or symbol (a name on that line). */
function position(args: Record<string, unknown>, abs: string): { line: number; character: number } {
  const line = Number(args.line);
  if (!Number.isInteger(line) || line < 1) throw new ToolError('definition, references and hover need line (1-based)');
  let full: string;
  try {
    full = readFileSync(abs, 'utf8').split(/\r?\n/)[line - 1] ?? '';
  } catch {
    throw new ToolError(`no such file: ${String(args.path)}`);
  }
  if (args.character !== undefined) {
    const ch = Number(args.character);
    if (!Number.isInteger(ch) || ch < 1) throw new ToolError('character is 1-based');
    return { line: line - 1, character: ch - 1 };
  }
  if (typeof args.symbol === 'string' && args.symbol) {
    const m = new RegExp(`(?<![\\w$])${args.symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`).exec(full);
    if (!m) throw new ToolError(`\`${args.symbol}\` is not on line ${line}: ${full.trim().slice(0, 160)}`);
    return { line: line - 1, character: m.index };
  }
  return { line: line - 1, character: full.length - full.trimStart().length };
}

async function runOp(mgr: LspManager, root: string, op: string, args: Record<string, unknown>): Promise<string> {
  const query = typeof args.query === 'string' ? args.query : undefined;
  if (op === 'symbols' && query !== undefined && args.path === undefined) {
    throw new ToolError('symbols with query needs path: any file of the language to search, e.g. src/index.ts');
  }
  const abs = resolveInRoot(root, args.path);
  const shown = show(root, abs);
  const line = lineReader();
  if (op === 'diagnostics') {
    const diags = (await mgr.diagnostics(abs)).filter((d) => (d.severity ?? 1) <= 2);
    return diags.length ? capped(diagnosticLines(diags, shown), 'diagnostics') : `no errors or warnings in ${shown}`;
  }
  if (op === 'symbols') {
    if (query !== undefined) {
      const found = ((await mgr.workspace(abs, 'workspace/symbol', { query })) ?? []) as Symbol[];
      return found.length ? capped(symbolLines(found, root), 'symbols') : `no symbols match "${query}"`;
    }
    const outline = ((await mgr.request(abs, 'textDocument/documentSymbol')) ?? []) as Symbol[];
    return outline.length ? capped(symbolLines(outline, root), 'symbols') : `no symbols in ${shown}`;
  }
  const pos = position(args, abs);
  const at = `${shown}:${pos.line + 1}:${pos.character + 1}`;
  if (op === 'hover') {
    const text = hoverText(await mgr.request(abs, 'textDocument/hover', { position: pos }));
    return text || `no hover information at ${at}`;
  }
  const method = op === 'definition' ? 'textDocument/definition' : 'textDocument/references';
  const extra = op === 'references' ? { context: { includeDeclaration: true } } : {};
  const locs = locations(await mgr.request(abs, method, { position: pos, ...extra }));
  if (!locs.length) return `no ${op === 'definition' ? 'definition' : 'references'} found at ${at}`;
  return capped(
    locs.map((l) => {
      const p = pathOf(l.uri);
      return `${show(root, p)}:${l.range.start.line + 1}:${l.range.start.character + 1}: ${line(p, l.range.start.line)}`;
    }),
    'locations',
  );
}

/** The lsp tool: go to definition, find references, hover, symbols and diagnostics, from the project's language servers. */
export function lspTool(mgr: LspManager): Tool {
  return {
    readOnly: true,
    schema: {
      name: 'lsp',
      description:
        "Ask the project's language server. op: definition, references or hover at path + line (1-based) and either character (1-based) or symbol (a name on that line); symbols: the outline of path, or with query the workspace symbols matching it; diagnostics: the current errors and warnings in path.",
      parameters: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: OPS },
          path: { type: 'string' },
          line: { type: 'integer' },
          character: { type: 'integer' },
          symbol: { type: 'string' },
          query: { type: 'string' },
        },
        required: ['op'],
      },
    },
    async run(args, ctx) {
      const op = String(args.op ?? '');
      if (!OPS.includes(op)) throw new ToolError(`op must be one of: ${OPS.join(', ')}`);
      try {
        return await runOp(mgr, ctx.root, op, args);
      } catch (e) {
        if (e instanceof LspError) throw new ToolError(e.message);
        throw e;
      }
    },
  };
}

/** After edit or write changes a file that has a language server, the file's errors are added to the result. */
export function lspEditHook(mgr: LspManager, root: string): ToolHooks {
  return {
    async before() {
      return {};
    },
    async after(name, args, res) {
      if (!res.ok || (name !== 'edit' && name !== 'write')) return res;
      let abs: string;
      try {
        abs = resolveInRoot(root, args.path);
      } catch {
        return res;
      }
      if (mgr.pick(abs).kind !== 'found') return res;
      try {
        const errors = (await mgr.diagnostics(abs)).filter((d) => (d.severity ?? 1) === 1);
        if (!errors.length) return res;
        const shown = show(root, abs);
        const n = `${errors.length} error${errors.length > 1 ? 's' : ''}`;
        return { ...res, out: `${res.out}\n\nThe language server reports ${n} in ${shown} now:\n${capped(diagnosticLines(errors, shown), 'errors')}` };
      } catch {
        return res;
      }
    },
  };
}
