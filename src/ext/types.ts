/** What a tool call returns to the model. */
export interface ToolResult {
  out: string;
  ok: boolean;
}

/**
 * Hooks around every tool call in the chat: hook commands (hooks.ts) and extensions (host.ts). before may block the
 * call (its reason goes back to the model) or replace its arguments; after may change what the model sees.
 */
export interface ToolHooks {
  before(name: string, args: Record<string, unknown>): Promise<{ block?: string; args?: Record<string, unknown> }>;
  after(name: string, args: Record<string, unknown>, res: ToolResult): Promise<ToolResult>;
}

/** One ToolHooks that runs each in order: the first block wins, changed arguments pass on to the next. */
export function chainHooks(list: Array<ToolHooks | undefined>): ToolHooks | undefined {
  const hooks = list.filter((h): h is ToolHooks => h !== undefined);
  if (hooks.length === 0) return undefined;
  if (hooks.length === 1) return hooks[0];
  return {
    async before(name, args) {
      let cur = args;
      let changed = false;
      for (const h of hooks) {
        const r = await h.before(name, cur);
        if (r.block !== undefined) return { block: r.block };
        if (r.args) {
          cur = r.args;
          changed = true;
        }
      }
      return changed ? { args: cur } : {};
    },
    async after(name, args, res) {
      let cur = res;
      for (const h of hooks) cur = await h.after(name, args, cur);
      return cur;
    },
  };
}
