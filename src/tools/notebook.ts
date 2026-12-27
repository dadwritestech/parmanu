import { randomBytes } from 'node:crypto';
import { COPIED_NOTE, copiedNote } from './note';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { ToolError, norm, resolveInRoot, type Tool, type ToolContext } from './types';

/** A Jupyter notebook as nbformat 4 writes it; only the parts the tools touch are typed. */
interface Cell {
  cell_type: 'code' | 'markdown' | 'raw';
  id?: string;
  source: string | string[];
  metadata?: Record<string, unknown>;
  outputs?: Output[];
  execution_count?: number | null;
}
interface Output {
  output_type: string;
  text?: string | string[];
  data?: Record<string, unknown>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}
interface Notebook {
  cells: Cell[];
  nbformat?: number;
  nbformat_minor?: number;
  [k: string]: unknown;
}

const MAX_OUTPUT = 2_000;
const TYPES = ['code', 'markdown', 'raw'] as const;
const joined = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join('') : (v ?? ''));
// biome-ignore lint/suspicious/noControlCharactersInRegex: tracebacks carry ANSI colour codes
const noAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

function load(ctx: ToolContext, p: unknown): { abs: string; nb: Notebook; raw: string } {
  const abs = resolveInRoot(ctx.root, p);
  if (!abs.toLowerCase().endsWith('.ipynb')) throw new ToolError(`not a notebook (.ipynb): ${String(p)}`);
  if (!existsSync(abs)) throw new ToolError(`no such notebook: ${String(p)}`);
  const raw = readFileSync(abs, 'utf8');
  let nb: Notebook;
  try {
    nb = JSON.parse(raw) as Notebook;
  } catch (e) {
    throw new ToolError(`${String(p)} is not valid notebook JSON: ${(e as Error).message}`);
  }
  if (!Array.isArray(nb.cells)) throw new ToolError(`${String(p)} has no cells (only nbformat 4 notebooks are supported)`);
  return { abs, nb, raw };
}

/** One output as text: streams and text/plain as they are, errors as name, value and traceback, images by type. */
function outputText(o: Output): string {
  if (o.output_type === 'stream') return joined(o.text);
  if (o.output_type === 'error') return noAnsi([`${o.ename}: ${o.evalue}`, ...(o.traceback ?? [])].join('\n'));
  const data = o.data ?? {};
  if ('text/plain' in data) return joined(data['text/plain'] as string | string[]);
  const kinds = Object.keys(data);
  return kinds.length ? `[${kinds.join(', ')} output]` : '';
}

/** A cell for the model: its number, type and id, the source, then its outputs (cut when long). */
export function renderCell(c: Cell, i: number): string {
  const head = `--- cell ${i} [${c.cell_type}]${c.id ? ` id=${c.id}` : ''}${c.execution_count ? ` In[${c.execution_count}]` : ''} ---`;
  const out = (c.outputs ?? []).map((o) => outputText(o).trimEnd()).filter(Boolean).join('\n').trimEnd();
  const cut = out.length > MAX_OUTPUT ? `${out.slice(0, MAX_OUTPUT)}\n[output cut: ${out.length - MAX_OUTPUT} more characters]` : out;
  return [head, joined(c.source), ...(cut ? ['--- output ---', cut] : [])].join('\n');
}

/** The cell a call names: cell_id first, then cell_number (from 0). */
function findCell(nb: Notebook, args: Record<string, unknown>): number {
  if (typeof args.cell_id === 'string' && args.cell_id) {
    const i = nb.cells.findIndex((c) => c.id === args.cell_id);
    if (i < 0) throw new ToolError(`no cell with id ${args.cell_id}`);
    return i;
  }
  const n = args.cell_number;
  if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < nb.cells.length) return n;
  if (n === undefined) throw new ToolError('give cell_id or cell_number');
  throw new ToolError(`cell_number must be 0 to ${nb.cells.length - 1}`);
}

/** Source as nbformat stores it: a list of lines, each but the last ending in a new line. */
const toSource = (s: string): string[] => (s ? s.split(/(?<=\n)/) : []);

export const notebookReadTool: Tool = {
  readOnly: true,
  schema: {
    name: 'notebook_read',
    description: 'Read a Jupyter notebook (.ipynb): every cell with its number, type, id, source and outputs. Give cell_number or cell_id for one cell.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The notebook, relative to the repository root.' },
        cell_number: { type: 'number', description: 'One cell, counted from 0.' },
        cell_id: { type: 'string', description: 'One cell, by its id.' },
      },
      required: ['path'],
    },
  },
  async run(args, ctx) {
    const { nb } = load(ctx, args.path);
    if (args.cell_id !== undefined || args.cell_number !== undefined) {
      const i = findCell(nb, args);
      return renderCell(nb.cells[i]!, i);
    }
    if (!nb.cells.length) return `${String(args.path)}: no cells`;
    return [`${String(args.path)}: ${nb.cells.length} cells`, ...nb.cells.map(renderCell)].join('\n\n');
  },
};

export const notebookEditTool: Tool = {
  readOnly: false,
  schema: {
    name: 'notebook_edit',
    description:
      'Change one cell of a Jupyter notebook (.ipynb). edit_mode replace (default) sets the cell source and clears its outputs; insert adds a cell after the one named (or first, when none is); delete removes it. Read the notebook first.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The notebook, relative to the repository root.' },
        cell_id: { type: 'string', description: 'The cell, by its id.' },
        cell_number: { type: 'number', description: 'The cell, counted from 0 (when it has no id).' },
        new_source: { type: 'string', description: 'The new source of the cell (replace, insert).' },
        cell_type: { type: 'string', enum: [...TYPES], description: 'code or markdown; needed for insert.' },
        edit_mode: { type: 'string', enum: ['replace', 'insert', 'delete'] },
      },
      required: ['path'],
    },
  },
  async run(args, ctx) {
    const { abs, nb, raw } = load(ctx, args.path);
    const rel = norm(relative(ctx.root, abs));
    const mode = (args.edit_mode as string | undefined) ?? 'replace';
    if (!['replace', 'insert', 'delete'].includes(mode)) throw new ToolError('edit_mode must be replace, insert or delete');
    const type = args.cell_type as Cell['cell_type'] | undefined;
    if (type !== undefined && !TYPES.includes(type)) throw new ToolError('cell_type must be code, markdown or raw');
    const source = typeof args.new_source === 'string' ? args.new_source : undefined;
    if (source !== undefined && copiedNote(source)) {
      ctx.edits.push({ path: rel, ok: false, reason: COPIED_NOTE });
      throw new ToolError(COPIED_NOTE);
    }
    let msg: string;
    if (mode === 'delete') {
      const i = findCell(nb, args);
      nb.cells.splice(i, 1);
      msg = `Deleted cell ${i} of ${rel}.`;
    } else if (mode === 'insert') {
      if (source === undefined) throw new ToolError('new_source is required');
      if (!type) throw new ToolError('cell_type is required to insert a cell');
      const at = args.cell_id !== undefined || args.cell_number !== undefined ? findCell(nb, args) + 1 : 0;
      const ids = (nb.nbformat ?? 4) > 4 || (nb.nbformat_minor ?? 0) >= 5 || nb.cells.some((c) => c.id);
      const cell: Cell = {
        cell_type: type,
        ...(ids ? { id: randomBytes(4).toString('hex') } : {}),
        metadata: {},
        source: toSource(source),
        ...(type === 'code' ? { execution_count: null, outputs: [] } : {}),
      };
      nb.cells.splice(at, 0, cell);
      msg = `Inserted ${type} cell ${at}${cell.id ? ` (id=${cell.id})` : ''} in ${rel}.`;
    } else {
      if (source === undefined) throw new ToolError('new_source is required');
      const i = findCell(nb, args);
      const c = nb.cells[i]!;
      const to = type ?? c.cell_type;
      c.source = toSource(source);
      if (to === 'code') {
        c.outputs = [];
        c.execution_count = null;
      } else {
        delete c.outputs;
        delete c.execution_count;
      }
      c.cell_type = to;
      msg = `Replaced cell ${i} of ${rel}.`;
    }
    // Keep the file's own indent (Jupyter writes 1) and line endings, so the diff is the cell alone.
    const indent = /^\{\r?\n( +)"/.exec(raw)?.[1]?.length ?? 1;
    let text = `${JSON.stringify(nb, null, indent)}\n`;
    if (raw.includes('\r\n')) text = text.replaceAll('\n', '\r\n');
    writeFileSync(abs, text);
    ctx.edits.push({ path: rel, ok: true });
    return msg;
  },
};
