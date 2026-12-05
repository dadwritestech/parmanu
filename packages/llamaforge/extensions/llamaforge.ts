// @parmanu/llamaforge: /models, /load <id> and /unload <id> for a LlamaForge (or llama-server router) on this machine.
// The router key is read from LLAMAFORGE_API_KEY, or router_api_key in LlamaForge's config.json, into memory only:
// it is sent as a Bearer header and never printed, logged or handed to the model.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

interface Api {
  registerCommand(name: string, cmd: { description: string; run(arg: string): Promise<void> | void }): void;
  notify(text: string, tone?: 'dim' | 'yellow' | 'red'): void;
}

export interface Options {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  home?: string;
}

/** Where LlamaForge keeps its config: LLAMAFORGE_CONFIG, else ~/LlamaForge/config.json. */
export const configPath = (env: Record<string, string | undefined>, home: string): string => env.LLAMAFORGE_CONFIG || join(home, 'LlamaForge', 'config.json');

/** The router key, or null. Never returned to the chat. */
export function routerKey(o: Options = {}): string | null {
  const env = o.env ?? process.env;
  if (env.LLAMAFORGE_API_KEY) return env.LLAMAFORGE_API_KEY;
  const p = configPath(env, o.home ?? homedir());
  try {
    if (!existsSync(p)) return null;
    const k = (JSON.parse(readFileSync(p, 'utf8')) as { router_api_key?: unknown }).router_api_key;
    return typeof k === 'string' && k ? k : null;
  } catch {
    return null;
  }
}

/** A router client. Errors carry the status and path only, never the key. */
export function client(o: Options = {}) {
  const env = o.env ?? process.env;
  const f = o.fetch ?? fetch;
  const base = (env.LLAMAFORGE_URL || 'http://localhost:8080/v1').replace(/\/$/, '');
  // POST /models/load and /models/unload live at the router's root, beside /v1.
  const roots = /\/v1$/.test(base) ? [base.slice(0, -3), base] : [base];
  const headers = (): Record<string, string> => {
    const k = routerKey(o);
    return { 'content-type': 'application/json', ...(k ? { authorization: `Bearer ${k}` } : {}) };
  };
  return {
    base,
    async list(): Promise<{ id: string; loaded?: boolean }[]> {
      const r = await f(`${base}/models`, { headers: headers(), signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`GET /models: HTTP ${r.status}${r.status === 401 ? ' (set LLAMAFORGE_API_KEY or LLAMAFORGE_CONFIG)' : ''}`);
      const j = (await r.json()) as { data?: { id?: unknown; status?: { value?: unknown } }[] };
      return (j.data ?? [])
        .filter((m) => typeof m.id === 'string')
        .map((m) => (typeof m.status?.value === 'string' ? { id: String(m.id), loaded: m.status.value === 'loaded' } : { id: String(m.id) }))
        .sort((a, b) => Number(!a.loaded) - Number(!b.loaded) || a.id.localeCompare(b.id));
    },
    async post(action: 'load' | 'unload', id: string): Promise<void> {
      let status = 0;
      for (const root of roots) {
        const r = await f(`${root}/models/${action}`, { method: 'POST', headers: headers(), body: JSON.stringify({ model: id }), signal: AbortSignal.timeout(120_000) });
        status = r.status;
        if (r.status !== 404) break;
      }
      if (status < 200 || status >= 300) throw new Error(`POST /models/${action}: HTTP ${status}`);
    },
  };
}

export default function (parmanu: Api, o: Options = {}) {
  const c = client(o);
  const safely = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      parmanu.notify(`llamaforge at ${c.base}: ${(e as Error).message}`, 'red');
    }
  };
  parmanu.registerCommand('models', {
    description: 'the models LlamaForge has, loaded ones first',
    run: () =>
      safely(async () => {
        const ms = await c.list();
        parmanu.notify(ms.length ? ms.map((m) => `${m.loaded ? '● ' : '  '}${m.id}`).join('\n') : 'LlamaForge has no models.');
      }),
  });
  for (const action of ['load', 'unload'] as const) {
    parmanu.registerCommand(action, {
      description: `${action} a LlamaForge model: /${action} <id>`,
      run: (arg) =>
        safely(async () => {
          const id = arg.trim();
          if (!id) return parmanu.notify(`usage: /${action} <model id> (see /models)`, 'yellow');
          await c.post(action, id);
          parmanu.notify(`${action === 'load' ? 'loading' : 'unloaded'} ${id}`);
        }),
    });
  }
}
