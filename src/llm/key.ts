import { existsSync, readFileSync } from 'node:fs';

type Env = Record<string, string | undefined>;

/** Never log the return value. */
export function resolveApiKey(env: Env = process.env): string | undefined {
  if (env.ANU_API_KEY) return env.ANU_API_KEY;
  const cfg = env.ANU_LLAMAFORGE_CONFIG;
  if (cfg && existsSync(cfg)) {
    try {
      const key = JSON.parse(readFileSync(cfg, 'utf8')).router_api_key;
      if (typeof key === 'string' && key) return key;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function redact(text: string, secret: string | undefined): string {
  return secret ? text.split(secret).join('[redacted]') : text;
}
