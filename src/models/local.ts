export interface LocalModel {
  id: string;
  /** LlamaForge's router reports whether each model is in memory; plain servers do not. */
  loaded?: boolean;
}

/** GET {baseUrl}/models with a 5 s timeout: loaded models first, then by id. */
export async function listLocal(baseUrl: string, apiKey: string | null | undefined, fetchFn: typeof fetch = fetch): Promise<LocalModel[]> {
  const r = await fetchFn(`${baseUrl.replace(/\/$/, '')}/models`, {
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`GET /models: HTTP ${r.status}`);
  const j = (await r.json()) as { data?: Array<{ id?: unknown; status?: { value?: unknown } }> };
  const out: LocalModel[] = (j.data ?? [])
    .filter((m) => typeof m.id === 'string' && m.id)
    .map((m) => {
      const v = m.status?.value;
      return typeof v === 'string' ? { id: String(m.id), loaded: v === 'loaded' } : { id: String(m.id) };
    });
  const rank = (m: LocalModel) => (m.loaded ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

/**
 * Unloads a model from LlamaForge's router and waits until it has left memory. The router serves POST /models/unload
 * at its root, beside /v1, so a base URL ending in /v1 is tried without it first. The unload only signals the model's
 * process, so this polls GET {baseUrl}/models until the model no longer shows as loaded. Throws on a refusal or when
 * it is still loaded after waitMs.
 */
export async function unloadLocal(
  baseUrl: string,
  apiKey: string | null | undefined,
  id: string,
  fetchFn: typeof fetch = fetch,
  waitMs = 60_000,
  pollMs = 500,
): Promise<void> {
  const base = baseUrl.replace(/\/$/, '');
  const roots = /\/v1$/.test(base) ? [base.slice(0, -3), base] : [base];
  let status = 0;
  for (const root of roots) {
    const r = await fetchFn(`${root}/models/unload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model: id }),
      signal: AbortSignal.timeout(30_000),
    });
    status = r.status;
    if (r.ok) break;
    if (r.status !== 404) break;
  }
  if (status < 200 || status >= 300) throw new Error(`POST /models/unload: HTTP ${status}`);
  const end = Date.now() + waitMs;
  for (;;) {
    const still = (await listLocal(baseUrl, apiKey, fetchFn).catch(() => [])).some((m) => m.id === id && m.loaded);
    if (!still) return;
    if (Date.now() >= end) throw new Error(`still loaded ${Math.round(waitMs / 1000)}s after the unload`);
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
