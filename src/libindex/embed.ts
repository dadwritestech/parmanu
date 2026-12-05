import type { Store, Sym } from './store';

/**
 * Phase 3 of the library index, optional: meaning search over the index for questions in words ("combine two
 * observables"), where full-text search only matches the words that are literally in a name. Off unless
 * ANU_EMBED_URL points at an OpenAI-compatible `/embeddings` endpoint (LlamaForge serves one for a loaded embedding
 * model). The vectors live in the same store, so an environment is embedded once.
 */
export interface Embedder {
  embed(texts: string[]): Promise<Float32Array[]>;
}

const BATCH = 64;

export function embedderFromEnv(env: Record<string, string | undefined>, http: typeof fetch = fetch): Embedder | null {
  const base = env.ANU_EMBED_URL?.trim();
  if (!base) return null;
  const url = base.replace(/\/+$/, '').replace(/\/embeddings$/, '') + '/embeddings';
  const model = env.ANU_EMBED_MODEL || 'default';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (env.ANU_EMBED_KEY) headers.Authorization = `Bearer ${env.ANU_EMBED_KEY}`;
  return {
    async embed(texts) {
      const r = await http(url, { method: 'POST', headers, body: JSON.stringify({ model, input: texts }), signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`embeddings: HTTP ${r.status}`);
      const j = (await r.json()) as { data?: { index?: number; embedding: number[] }[] };
      const data = [...(j.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      if (data.length !== texts.length) throw new Error(`embeddings: got ${data.length} vectors for ${texts.length} texts`);
      return data.map((d) => normalize(Float32Array.from(d.embedding)));
    },
  };
}

/** What a symbol is embedded as: where it lives, its name split into words, and its signature. */
export const symText = (s: Sym) => `${s.lang} ${s.pkg} ${s.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ')}: ${s.sig}`.slice(0, 400);

/** Embeds up to `limit` symbols that have no vector yet. Returns how many were embedded. */
export async function embedPending(store: Store, embedder: Embedder, limit: number, stop: () => boolean = () => false): Promise<number> {
  let done = 0;
  while (done < limit && !stop()) {
    const rows = store.unembedded(Math.min(BATCH, limit - done));
    if (!rows.length) break;
    const vecs = await embedder.embed(rows.map(symText));
    if (stop()) break;
    rows.forEach((r, i) => store.putVector(r.id, vecs[i]));
    done += rows.length;
  }
  return done;
}

function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

/** The ids of the `k` stored vectors nearest the (normalized) query vector, nearest first. */
export function nearestIds(vectors: { id: number; vec: Float32Array }[], q: Float32Array, k: number): number[] {
  const scored: { id: number; s: number }[] = [];
  for (const { id, vec } of vectors) {
    if (vec.length !== q.length) continue; // a vector from another embedding model
    let s = 0;
    for (let i = 0; i < q.length; i++) s += q[i] * vec[i];
    scored.push({ id, s });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, k).map((x) => x.id);
}

/** Reciprocal rank fusion: an id ranked high in either list ranks high overall; in both, higher still. */
export function fuse(lists: number[][], k = 60): number[] {
  const score = new Map<number, number>();
  for (const list of lists) list.forEach((id, rank) => score.set(id, (score.get(id) ?? 0) + 1 / (k + rank + 1)));
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}
