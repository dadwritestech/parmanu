import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { nearestLines, replaceIgnoringIndent, startsInsideIndent } from './fuzzyedit';
import { numbered } from './numbered';
import { COPIED_NOTE, copiedNote } from './note';
import { listFiles } from './walk';
import { norm, resolveInRoot, ToolError, type Tool } from './types';

function str(v: unknown, name: string): string {
  if (typeof v !== 'string') throw new ToolError(`${name} must be a string`);
  return v;
}

const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });

export const readTool: Tool = {
  readOnly: true,
  schema: {
    name: 'read',
    description: 'Read a text file. Returns lines as `number|line`; everything after the bar is the line itself, indentation included.',
    parameters: obj(
      { path: { type: 'string' }, offset: { type: 'integer', description: 'first line, 1-based' }, limit: { type: 'integer', description: 'max lines, default 300' } },
      ['path'],
    ),
  },
  async run(args, ctx) {
    const abs = resolveInRoot(ctx.root, args.path);
    if (!existsSync(abs)) throw new ToolError(`file not found: ${args.path}`);
    const lines = readFileSync(abs, 'utf8').split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    const offset = Math.max(1, Number(args.offset) || 1);
    const limit = Math.min(1000, Math.max(1, Number(args.limit) || 300));
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const body = slice.map((l, i) => numbered(offset + i, l)).join('\n');
    const end = offset - 1 + slice.length;
    return end < lines.length ? `${body}\n[lines ${offset}-${end} of ${lines.length}; read with offset=${end + 1} for more]` : body || '(empty file)';
  },
};

// A rewrite to the same content looks like progress to the stall detector but changes nothing.
const NO_CHANGE = 'no change: the file already has exactly this content. Run the check, or make a different change.';

// sphinx-8035, gn4: three edits in a row whose new text was a copy of old, each right after a long think. The model
// had decided on a change but did not write it; telling it so is more useful than "the file already has this".
export const SAME_TEXT =
  'no change: new is identical to old, so this edit changes nothing. If you meant to change these lines, put them in new as they should read after the change.';

export const writeTool: Tool = {
  readOnly: false,
  schema: {
    name: 'write',
    description: 'Create a file or replace its whole content. Use edit to change part of an existing file.',
    parameters: obj({ path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
  },
  async run(args, ctx) {
    const abs = resolveInRoot(ctx.root, args.path);
    const content = str(args.content, 'content');
    const rel = norm(relative(ctx.root, abs));
    if (copiedNote(content)) {
      ctx.edits.push({ path: rel, ok: false, reason: COPIED_NOTE });
      throw new ToolError(COPIED_NOTE);
    }
    if (existsSync(abs) && readFileSync(abs, 'utf8').replace(/\r\n/g, '\n') === content.replace(/\r\n/g, '\n')) {
      ctx.edits.push({ path: rel, ok: false, reason: NO_CHANGE });
      throw new ToolError(NO_CHANGE);
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    ctx.edits.push({ path: rel, ok: true });
    return `wrote ${content.split('\n').length} lines to ${rel}`;
  },
};

export const editTool: Tool = {
  readOnly: false,
  schema: {
    name: 'edit',
    description: 'Replace one exact snippet in a file. `old` must match exactly once; include surrounding lines to make it unique.',
    parameters: obj({ path: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' } }, ['path', 'old', 'new']),
  },
  async run(args, ctx) {
    const abs = resolveInRoot(ctx.root, args.path);
    const rel = norm(relative(ctx.root, abs));
    const fail = (reason: string): never => {
      ctx.edits.push({ path: rel, ok: false, reason });
      throw new ToolError(reason);
    };
    const oldS = str(args.old, 'old');
    const newS = str(args.new, 'new');
    if (!existsSync(abs)) fail(`file not found: ${rel}. Use write to create a new file.`);
    if (!oldS) fail('old must not be empty');
    if (oldS === newS) fail(SAME_TEXT);
    // When old holds the note too, it is already in the file and this edit may be the one that removes it.
    if (copiedNote(newS) && !copiedNote(oldS)) fail(COPIED_NOTE);
    const text = readFileSync(abs, 'utf8');
    const crlf = text.includes('\r\n');
    const o = crlf ? oldS.replace(/\r?\n/g, '\r\n') : oldS;
    const n = crlf ? newS.replace(/\r?\n/g, '\r\n') : newS;
    const many = (c: number) => fail(`old text matches ${c} places in ${rel}. Include more surrounding lines so it matches once.`);
    const count = text.split(o).length - 1;
    if (count > 1) many(count);
    if (count === 1) {
      const shallow = startsInsideIndent(text, o) ? replaceIgnoringIndent(text, oldS, newS) : null;
      writeFileSync(abs, shallow?.kind === 'ok' ? shallow.text : text.replace(o, () => n));
      ctx.edits.push({ path: rel, ok: true });
      return `edited ${rel}`;
    }
    // No exact match: small models often get the indentation wrong. Retry ignoring it.
    const loose = replaceIgnoringIndent(text, oldS, newS);
    if (loose.kind === 'many') many(loose.count);
    if (loose.kind === 'ok') {
      writeFileSync(abs, loose.text);
      ctx.edits.push({ path: rel, ok: true });
      return `edited ${rel} (matched ignoring indentation; kept the file's indentation)`;
    }
    const near = nearestLines(text, oldS);
    return fail(
      near
        ? `old text not found in ${rel}. Nearest lines in the file (the "N|" prefix is the line number, not part of the line):\n${near}\nCopy the exact lines into old, without line numbers.`
        : `old text not found in ${rel}. Read the file again and copy the exact lines.`,
    );
  },
};

export const globTool: Tool = {
  readOnly: true,
  schema: {
    name: 'glob',
    description: 'List repository files matching a glob pattern such as "**/*.py".',
    parameters: obj({ pattern: { type: 'string' } }, ['pattern']),
  },
  async run(args, ctx) {
    const g = new Bun.Glob(str(args.pattern, 'pattern'));
    const hits = listFiles(ctx.root).filter((f) => g.match(f));
    if (hits.length === 0) return 'no files match';
    return hits.slice(0, 200).join('\n') + (hits.length > 200 ? `\n[${hits.length - 200} more]` : '');
  },
};

export const grepTool: Tool = {
  readOnly: true,
  schema: {
    name: 'grep',
    description:
      'Search file contents with a regular expression (JavaScript syntax), faster than grep in the shell. Lines are printed as path:line:text.',
    parameters: obj(
      {
        pattern: { type: 'string' },
        path: { type: 'string', description: 'a file or directory to search in; default the whole repository' },
        glob: { type: 'string', description: 'only files whose name matches, e.g. "*.py", or whose path matches, e.g. "django/db/**/*.py"' },
        ignore_case: { type: 'boolean' },
        context: { type: 'integer', description: 'lines of context before and after each match, at most 5' },
        files_only: { type: 'boolean', description: 'list matching files with their match counts instead of lines' },
      },
      ['pattern'],
    ),
  },
  async run(args, ctx) {
    let re: RegExp;
    try {
      re = new RegExp(str(args.pattern, 'pattern'), args.ignore_case === true ? 'i' : '');
    } catch (e) {
      throw new ToolError(`invalid regex: ${(e as Error).message}`);
    }
    const scope = typeof args.path === 'string' && args.path ? norm(relative(ctx.root, resolveInRoot(ctx.root, args.path))) : '';
    const globArg = typeof args.glob === 'string' && args.glob.trim() ? args.glob.trim() : '';
    const g = globArg ? new Bun.Glob(globArg) : null;
    const nameOnly = !globArg.includes('/');
    const ctxN = Math.min(5, Math.max(0, Math.floor(Number(args.context) || 0)));
    const filesOnly = args.files_only === true;
    const out: string[] = [];
    const LIMIT = filesOnly ? 200 : 100;
    let matches = 0;
    let more = 0;
    for (const f of listFiles(ctx.root)) {
      if (scope && f !== scope && !f.startsWith(`${scope}/`)) continue;
      if (g && !g.match(nameOnly ? f.slice(f.lastIndexOf('/') + 1) : f)) continue;
      const abs = join(ctx.root, f);
      if (statSync(abs).size > 1_000_000) continue;
      const buf = readFileSync(abs);
      if (buf.includes(0)) continue;
      const lines = buf.toString('utf8').split(/\r?\n/);
      if (lines.at(-1) === '') lines.pop();
      const hits: number[] = [];
      for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i);
      if (!hits.length) continue;
      if (filesOnly) {
        if (out.length < LIMIT) out.push(`${f}: ${hits.length}`);
        else more++;
        continue;
      }
      let shownTo = -1;
      for (const i of hits) {
        if (matches >= LIMIT) {
          more++;
          continue;
        }
        matches++;
        const from = Math.max(i - ctxN, shownTo + 1);
        if (ctxN && shownTo >= 0 && from > shownTo + 1) out.push('--');
        for (let j = from; j <= Math.min(lines.length - 1, i + ctxN); j++) {
          out.push(`${f}:${j + 1}${j === i ? ':' : '-'}${lines[j].trimEnd().slice(0, 200)}`);
          shownTo = j;
        }
      }
    }
    if (!out.length) return 'no matches';
    return out.join('\n') + (more ? `\n[${more} more ${filesOnly ? 'files' : 'matches'} not shown; narrow the search with path or glob]` : '');
  },
};
