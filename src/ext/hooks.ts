import { spawn } from 'node:child_process';
import { killTree } from '../tools/procs';
import { CC_TOOL_NAMES, type HookEvent, type HookTable, matches } from './hook-config';
import type { ToolHooks } from './types';

/** What one hook command did. */
export interface HookRun {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs one hook command through the shell with the event's JSON on stdin, as Claude Code does. */
export function runHookCommand(command: string, input: unknown, cwd: string, timeoutMs: number): Promise<HookRun> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (code: number | null, timedOut: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      env: { ...process.env, CLAUDE_PROJECT_DIR: cwd, ANU_PROJECT_DIR: cwd },
    });
    // A hung hook is killed with its children, by PID; its output so far is kept.
    const timer = setTimeout(() => {
      if (child.pid) killTree(child.pid);
      done(null, true);
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      stderr += e.message;
      done(null, false);
    });
    child.on('close', (code) => done(code, false));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

/** What a hook run means for parmanu: block with a reason, replace a tool's input, add context, or show a note. */
export interface HookOutcome {
  block?: string;
  updatedInput?: Record<string, unknown>;
  context?: string;
  note?: string;
}

/**
 * Claude Code's protocol: exit 0 is success and stdout may be JSON; exit 2 blocks with stderr as the reason; any other
 * exit is an error that does not block. Plain stdout is context for UserPromptSubmit and SessionStart only.
 */
export function interpret(ev: HookEvent, r: HookRun, source: string): HookOutcome {
  if (r.timedOut) return { note: `A ${ev} hook from ${source} timed out` };
  if (r.code === 2) return { block: r.stderr.trim() || `blocked by a ${ev} hook` };
  if (r.code !== 0) return { note: `A ${ev} hook from ${source} failed (exit ${r.code ?? 'none'}): ${r.stderr.trim().split('\n')[0]}`.trim() };
  const out = r.stdout.trim();
  let j: Record<string, unknown> | null = null;
  if (out.startsWith('{')) {
    try {
      j = JSON.parse(out) as Record<string, unknown>;
    } catch {
      j = null;
    }
  }
  if (!j) return (ev === 'UserPromptSubmit' || ev === 'SessionStart') && out ? { context: out } : {};
  const o: HookOutcome = {};
  const spec = (j.hookSpecificOutput ?? {}) as Record<string, unknown>;
  const reason = typeof j.reason === 'string' ? j.reason : '';
  if (j.decision === 'block') o.block = reason || `blocked by a ${ev} hook`;
  if (spec.permissionDecision === 'deny') {
    const why = typeof spec.permissionDecisionReason === 'string' ? spec.permissionDecisionReason : '';
    o.block = why || reason || `denied by a ${ev} hook`;
  }
  if (spec.updatedInput && typeof spec.updatedInput === 'object') o.updatedInput = spec.updatedInput as Record<string, unknown>;
  if (typeof spec.additionalContext === 'string' && spec.additionalContext.trim()) o.context = spec.additionalContext.trim();
  return o;
}

/** The hook table, run for parmanu's events. Failures and timeouts go to note; nothing here throws. */
export class Hooks {
  constructor(
    readonly table: HookTable,
    private cwd: string,
    private sessionId: () => string,
    private note: (text: string) => void,
  ) {}

  get empty(): boolean {
    return Object.values(this.table).every((g) => !g?.length);
  }

  has(ev: HookEvent): boolean {
    return Boolean(this.table[ev]?.length);
  }

  /** Runs the event's hooks (for a tool event, those whose matcher covers the tool) in order; the first block stops the rest. */
  async fire(ev: HookEvent, fields: Record<string, unknown>, tool?: string): Promise<HookOutcome> {
    const groups = (this.table[ev] ?? []).filter((g) => tool === undefined || matches(g.matcher, tool));
    const input = { session_id: this.sessionId(), cwd: this.cwd, hook_event_name: ev, ...fields };
    const context: string[] = [];
    let updatedInput: Record<string, unknown> | undefined;
    for (const g of groups) {
      for (const h of g.hooks) {
        const r = interpret(ev, await runHookCommand(h.command, input, this.cwd, h.timeoutMs), h.source);
        if (r.note) this.note(r.note);
        if (r.context) context.push(r.context);
        if (r.updatedInput) updatedInput = r.updatedInput;
        if (r.block !== undefined) return { block: r.block, ...(context.length ? { context: context.join('\n') } : {}) };
      }
    }
    return { ...(updatedInput ? { updatedInput } : {}), ...(context.length ? { context: context.join('\n') } : {}) };
  }

  /** PreToolUse and PostToolUse as tool hooks for the agent; undefined when there are none. */
  toolHooks(): ToolHooks | undefined {
    if (!this.has('PreToolUse') && !this.has('PostToolUse')) return undefined;
    return {
      before: async (name, args) => {
        if (!this.has('PreToolUse')) return {};
        const r = await this.fire('PreToolUse', { tool_name: CC_TOOL_NAMES[name] ?? name, tool_input: args }, name);
        if (r.block !== undefined) return { block: `Blocked by a PreToolUse hook: ${r.block}` };
        return r.updatedInput ? { args: r.updatedInput } : {};
      },
      after: async (name, args, res) => {
        if (!this.has('PostToolUse')) return res;
        const r = await this.fire('PostToolUse', { tool_name: CC_TOOL_NAMES[name] ?? name, tool_input: args, tool_response: res.out }, name);
        const extra = [r.block, r.context].filter(Boolean).join('\n');
        return extra ? { out: `${res.out}\n\n[PostToolUse hook]\n${extra}`, ok: res.ok } : res;
      },
    };
  }

  /** One line per hook command, for /hooks. */
  describe(): string[] {
    const out: string[] = [];
    for (const [ev, groups] of Object.entries(this.table))
      for (const g of groups ?? []) for (const h of g.hooks) out.push(`${ev}${g.matcher ? ` [${g.matcher}]` : ''}: ${h.command}  (${h.source})`);
    return out;
  }
}
