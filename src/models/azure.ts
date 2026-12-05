import { InfraError } from '../llm/client';

type Env = Record<string, string | undefined>;

export const AZURE_SCOPE = 'https://cognitiveservices.azure.com/.default';
const RESOURCE = 'https://cognitiveservices.azure.com';

export interface AzureOptions {
  env: Env;
  fetchFn?: typeof fetch;
  /** Runs a command line; tests replace the az call. */
  run?: (cmd: string) => { code: number; out: string };
  /** Milliseconds since the epoch. */
  now?: () => number;
}

interface Token {
  value: string;
  /** When to fetch a new one: a minute before it expires. */
  until: number;
}

function hostRun(cmd: string): { code: number; out: string } {
  const argv = process.platform === 'win32' ? ['cmd', '/d', '/s', '/c', cmd] : ['sh', '-c', cmd];
  const r = Bun.spawnSync(argv, { stdout: 'pipe', stderr: 'pipe', timeout: 30_000 });
  return { code: r.exitCode ?? -1, out: r.stdout.toString() };
}

/**
 * An Azure AD (Entra ID) token for Azure OpenAI and Azure AI Foundry: AZURE_OPENAI_AD_TOKEN as it is; else the
 * client-secret flow with AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET; else `az account get-access-token`.
 * Kept until a minute before it expires. Never log it.
 */
export function azureToken(o: AzureOptions): () => Promise<string> {
  const now = o.now ?? Date.now;
  let cached: Token | null = null;
  const fetchToken = async (): Promise<Token> => {
    const e = o.env;
    if (e.AZURE_OPENAI_AD_TOKEN) return { value: e.AZURE_OPENAI_AD_TOKEN, until: Number.POSITIVE_INFINITY };
    if (e.AZURE_TENANT_ID && e.AZURE_CLIENT_ID && e.AZURE_CLIENT_SECRET) {
      const host = (e.AZURE_AUTHORITY_HOST ?? 'https://login.microsoftonline.com').replace(/\/$/, '');
      const res = await (o.fetchFn ?? fetch)(`${host}/${encodeURIComponent(e.AZURE_TENANT_ID)}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: e.AZURE_CLIENT_ID, client_secret: e.AZURE_CLIENT_SECRET, scope: AZURE_SCOPE }).toString(),
      });
      const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
      if (!res.ok || !j.access_token) throw new InfraError(`Azure AD: the token request failed (HTTP ${res.status}${j.error ? `, ${j.error}` : ''})`);
      return { value: j.access_token, until: now() + (Number(j.expires_in ?? 3600) - 60) * 1000 };
    }
    const r = (o.run ?? hostRun)(`az account get-access-token --resource ${RESOURCE} --output json`);
    let j: { accessToken?: string; expires_on?: number | string } = {};
    try {
      j = JSON.parse(r.out);
    } catch {
      // Not JSON: az failed or is missing; said below.
    }
    if (r.code !== 0 || !j.accessToken) {
      throw new InfraError('Azure AD: no token. Run az login, or set AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET, or AZURE_OPENAI_AD_TOKEN');
    }
    const exp = Number(j.expires_on);
    return { value: j.accessToken, until: Number.isFinite(exp) && exp > 0 ? exp * 1000 - 60_000 : now() + 50 * 60_000 };
  };
  return async () => {
    if (!cached || now() >= cached.until) cached = await fetchToken();
    return cached.value;
  };
}

/** A fetch that adds `Authorization: Bearer <Azure AD token>` to every request. */
export function azureFetch(o: AzureOptions): typeof fetch {
  const token = azureToken(o);
  const f = o.fetchFn ?? fetch;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = { ...(init?.headers as Record<string, string> | undefined), authorization: `Bearer ${await token()}` };
    return f(input, { ...init, headers });
  }) as typeof fetch;
}
