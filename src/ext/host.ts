import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LedgerRecord } from '../ledger/ledger';
import { ToolError, type Tool } from '../tools/types';
import { runHookCommand } from './hooks';
import type { ToolHooks, ToolResult } from './types';

export type NoteTone = 'dim' | 'red' | 'yellow';

/** A tool an extension adds to the chat. */
export interface ExtTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments; default an object with no properties. */
  parameters?: Record<string, unknown>;
  readOnly?: boolean;
  run(args: Record<string, unknown>, ctx: { cwd: string }): Promise<string> | string;
}

/** A slash command an extension adds: /name arg. */
export interface ExtCommand {
  description: string;
  run(arg: string): Promise<void> | void;
}

/** The events an extension can listen to, with what each handler gets. */
export interface EventMap {
  session_start: { runId: string };
  input: { text: string };
  tool_call: { name: string; args: Record<string, unknown> };
  tool_result: { name: string; args: Record<string, unknown>; out: string; ok: boolean };
  agent_end: { status: string; summary: string };
}

/** What a handler may return: input takes block or text, tool_call block or args, tool_result out. */
export interface HandlerResult {
  block?: string;
  text?: string;
  args?: Record<string, unknown>;
  out?: string;
}

type Returns = HandlerResult | void | Promise<HandlerResult | void>;
// biome-ignore lint/suspicious/noExplicitAny: handlers get a different payload per event.
type Handler = (e: any) => Returns;

/** What an extension's default export gets: `export default function (parmanu) { ... }`. */
export interface ParmanuAPI {
  readonly cwd: string;
  on<K extends keyof EventMap>(event: K, handler: (e: EventMap[K]) => Returns): void;
  /** Ledger records as they are written: a record type (edit, check, compact, ...) or "ledger" for all of them. */
  on(event: string, handler: (r: LedgerRecord) => void | Promise<void>): void;
  registerTool(tool: ExtTool): void;
  registerCommand(name: string, cmd: ExtCommand): void;
  notify(text: string, tone?: NoteTone): void;
  sendUserMessage(text: string): void;
  exec(cmd: string, opts?: { timeoutMs?: number }): Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/** Tool names an extension may not take: parmanu's own. Overriding them comes later, behind permissions. */
const BUILTIN = new Set(['read', 'write', 'edit', 'glob', 'grep', 'bash', 'note', 'lookup', 'set_check', 'baseline', 'finish', 'docs', 'skill', 'ask_user']);
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const CMD_NAME = /^[a-z0-9][a-z0-9-]*$/;
/** Event names that are not ledger record types for an extension (the ledger has its own tool_call record). */
const CORE = new Set(['session_start', 'input', 'tool_call', 'tool_result', 'agent_end']);
const EXT_FILE = /\.(ts|js|mjs)$/;

interface Loaded {
  name: string;
  path: string;
  handlers: Map<string, Handler[]>;
  disabled: boolean;
}

export interface HostIO {
  cwd: string;
  note(text: string, tone?: NoteTone): void;
  /** Sends a message as if the user typed it (queued while a turn runs). */
  send(text: string): void;
  /** Command names an extension may not take (the built-in slash commands). */
  reserved?: string[];
}

/** Loads extensions and runs their handlers. A handler that throws turns its extension off; nothing here throws. */
export class ExtHost {
  readonly loaded: Loaded[] = [];
  readonly tools: Tool[] = [];
  readonly commands = new Map<string, ExtCommand & { source: string }>();
  readonly warnings: string[] = [];

  constructor(private io: HostIO) {}

  get empty(): boolean {
    return this.loaded.length === 0;
  }

  /** Imports one extension file and calls its default export. A failure is a warning, and the extension stays off. */
  async load(path: string): Promise<void> {
    const ext: Loaded = { name: basename(path).replace(EXT_FILE, ''), path, handlers: new Map(), disabled: false };
    let mod: { default?: unknown };
    try {
      mod = await import(pathToFileURL(resolve(path)).href);
    } catch (e) {
      this.warnings.push(`Extension ${path} did not load: ${(e as Error).message}`);
      return;
    }
    if (typeof mod.default !== 'function') {
      this.warnings.push(`Extension ${path} has no default export function; it is skipped`);
      return;
    }
    this.loaded.push(ext);
    try {
      await mod.default(this.api(ext));
    } catch (e) {
      ext.disabled = true;
      this.warnings.push(`Extension ${ext.name} failed while loading: ${(e as Error).message}; it is turned off`);
    }
  }

  private api(ext: Loaded): ParmanuAPI {
    const api = {
      cwd: this.io.cwd,
      on: (event: string, handler: Handler) => {
        const list = ext.handlers.get(event) ?? [];
        list.push(handler);
        ext.handlers.set(event, list);
      },
      registerTool: (t: ExtTool) => this.addTool(ext, t),
      registerCommand: (name: string, c: ExtCommand) => this.addCommand(ext, name, c),
      notify: (text: string, tone?: NoteTone) => this.io.note(String(text), tone),
      sendUserMessage: (text: string) => this.io.send(String(text)),
      exec: (cmd: string, opts?: { timeoutMs?: number }) => execShell(cmd, this.io.cwd, opts?.timeoutMs ?? 60_000),
    };
    return api as ParmanuAPI;
  }

  private addTool(ext: Loaded, t: ExtTool): void {
    if (!t || typeof t.name !== 'string' || !TOOL_NAME.test(t.name) || typeof t.run !== 'function') {
      this.warnings.push(`Extension ${ext.name}: a tool needs a name (letters, digits, _ or -) and a run function; it is skipped`);
      return;
    }
    if (BUILTIN.has(t.name) || this.tools.some((x) => x.schema.name === t.name)) {
      this.warnings.push(`Extension ${ext.name}: the tool name ${t.name} is taken; it is skipped`);
      return;
    }
    this.tools.push({
      readOnly: t.readOnly ?? false,
      schema: { name: t.name, description: String(t.description ?? ''), parameters: t.parameters ?? { type: 'object', properties: {} } },
      run: async (args) => {
        if (ext.disabled) throw new ToolError(`the ${ext.name} extension is turned off`);
        return String(await t.run(args, { cwd: this.io.cwd }));
      },
    });
  }

  private addCommand(ext: Loaded, name: string, c: ExtCommand): void {
    if (typeof name !== 'string' || !CMD_NAME.test(name) || typeof c?.run !== 'function') {
      this.warnings.push(`Extension ${ext.name}: a command needs a lowercase name and a run function; it is skipped`);
      return;
    }
    if (this.io.reserved?.includes(name) || this.commands.has(name)) {
      this.warnings.push(`Extension ${ext.name}: the command /${name} is taken; it is skipped`);
      return;
    }
    this.commands.set(name, {
      description: String(c.description ?? ''),
      source: ext.name,
      run: async (arg) => {
        if (ext.disabled) {
          this.io.note(`The ${ext.name} extension is turned off.`, 'yellow');
          return;
        }
        try {
          await c.run(arg);
        } catch (e) {
          this.fail(ext, e, `/${name}`);
        }
      },
    });
  }

  private fail(ext: Loaded, e: unknown, where: string): void {
    ext.disabled = true;
    this.io.note(`The ${ext.name} extension failed in ${where}: ${(e as Error)?.message ?? String(e)}. It is off for this session.`, 'red');
  }

  /** Whether a live extension has a handler for the event. */
  listens(event: string): boolean {
    return this.loaded.some((x) => !x.disabled && (x.handlers.get(event)?.length ?? 0) > 0);
  }

  /** Calls the event's handlers in load order; take sees each result and returns true to stop. */
  private async each(event: string, payload: () => unknown, take?: (r: HandlerResult) => boolean): Promise<void> {
    for (const ext of this.loaded) {
      for (const h of ext.handlers.get(event) ?? []) {
        if (ext.disabled) break;
        let r: HandlerResult | void;
        try {
          r = await h(payload());
        } catch (e) {
          this.fail(ext, e, event);
          break;
        }
        if (r && typeof r === 'object' && take?.(r)) return;
      }
    }
  }

  /** An event whose handlers' results are not used (session_start, agent_end). */
  async emit<K extends keyof EventMap>(event: K, payload: EventMap[K]): Promise<void> {
    await this.each(event, () => payload);
  }

  /** The input handlers: a block stops the message (its reason is shown); text replaces it for the next handler. */
  async input(text: string): Promise<{ block?: string; text: string }> {
    const st: { block?: string; text: string } = { text };
    await this.each('input', () => ({ text: st.text }), (r) => {
      if (r.block !== undefined) {
        st.block = String(r.block);
        return true;
      }
      if (typeof r.text === 'string') st.text = r.text;
      return false;
    });
    return st;
  }

  /** tool_call and tool_result handlers as tool hooks for the agent; undefined when no extension listens. */
  toolHooks(): ToolHooks | undefined {
    if (!this.listens('tool_call') && !this.listens('tool_result')) return undefined;
    return {
      before: async (name, args) => {
        const st: { block?: string; args: Record<string, unknown> } = { args };
        await this.each('tool_call', () => ({ name, args: st.args }), (r) => {
          if (r.block !== undefined) {
            st.block = String(r.block);
            return true;
          }
          if (r.args && typeof r.args === 'object') st.args = r.args;
          return false;
        });
        if (st.block !== undefined) return { block: `Blocked by an extension: ${st.block}` };
        return st.args === args ? {} : { args: st.args };
      },
      after: async (name, args, res) => {
        const st: { res: ToolResult } = { res };
        await this.each('tool_result', () => ({ name, args, out: st.res.out, ok: st.res.ok }), (r) => {
          if (typeof r.out === 'string') st.res = { out: r.out, ok: st.res.ok };
          return false;
        });
        return st.res;
      },
    };
  }

  /** Ledger records for listeners of their type or of "ledger". Fire and forget: the agent never waits for them. */
  ledger(r: LedgerRecord): void {
    if (!CORE.has(r.t) && this.listens(r.t)) void this.each(r.t, () => r);
    if (this.listens('ledger')) void this.each('ledger', () => r);
  }

  /** One line per extension, tool and command, for /extensions. */
  describe(): string[] {
    const out = this.loaded.map((x) => `${x.name}${x.disabled ? ' (off)' : ''}  ${x.path}`);
    for (const t of this.tools) out.push(`  tool ${t.schema.name}`);
    for (const [name, c] of this.commands) out.push(`  /${name}  ${c.description}  (${c.source})`);
    return out;
  }
}

/**
 * Extension files: ~/.anu/extensions (with includeGlobal), .anu/extensions (trusted projects), installed packages'
 * extension files and folders, then --extension paths.
 */
export function discoverExtensions(o: {
  root: string;
  parmanuHome: string;
  trusted: boolean;
  includeGlobal: boolean;
  extra?: string[];
  packages?: string[];
}): string[] {
  const dirs = [...(o.includeGlobal ? [join(o.parmanuHome, 'extensions')] : []), ...(o.trusted ? [join(o.root, '.anu', 'extensions')] : [])];
  const found: string[] = [];
  for (const d of [...dirs, ...(o.packages ?? [])]) {
    if (!existsSync(d)) continue;
    if (!statSync(d).isDirectory()) {
      if (EXT_FILE.test(d)) found.push(d);
      continue;
    }
    for (const f of readdirSync(d).sort()) if (EXT_FILE.test(f) && !f.endsWith('.d.ts')) found.push(join(d, f));
  }
  return [...found, ...(o.extra ?? []).map((p) => resolve(o.root, p))];
}

/** Runs a shell command for an extension: its exit code and output, killed by PID at the timeout. */
export async function execShell(cmd: string, cwd: string, timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const r = await runHookCommand(cmd, {}, cwd, timeoutMs);
  return { code: r.code, stdout: r.stdout, stderr: r.stderr };
}
