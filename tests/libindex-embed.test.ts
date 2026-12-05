import { describe, expect, test } from 'bun:test';
import { type Embedder, embedderFromEnv, embedPending, fuse, nearestIds, symText } from '../src/libindex/embed';
import { LibIndex } from '../src/libindex/index';
import { Store, type Sym } from '../src/libindex/store';

/** A stand-in embedding model that knows synonyms: each dimension is a concept, any of its words lights it. */
const CONCEPTS = [
  ['combine', 'merge', 'zip', 'join', 'latest'],
  ['observable', 'stream', 'streams', 'flowable'],
  ['filter', 'keep', 'select', 'where'],
  ['two', 'pair', 'bi', 'with'],
  ['string', 'text', 'chars'],
];
const fakeEmbedder = (calls: string[][] = []): Embedder => ({
  async embed(texts) {
    calls.push(texts);
    return texts.map((t) => {
      const words = t.toLowerCase().split(/[^a-z]+/);
      const v = Float32Array.from(CONCEPTS.map((c) => words.filter((w) => c.includes(w)).length));
      const n = Math.hypot(...v) || 1;
      return v.map((x) => x / n);
    });
  },
});

const row = (pkg: string, name: string, sig: string): Sym => ({ lang: 'java', pkg, name, kind: 'method', sig, src: 'x.jar' });
const ROWS = [
  row('io.reactivex.Observable', 'zipWith', 'Observable zipWith(ObservableSource, BiFunction)'),
  row('io.reactivex.Observable', 'filter', 'Observable filter(Predicate)'),
  row('java.lang.String', 'concat', 'String concat(String)'),
];

function index(embedder: Embedder | null) {
  const store = new Store(':memory:');
  store.add(ROWS);
  const lib = new LibIndex(store, async () => ({ code: 1, output: '', timedOut: false }), ['java']);
  lib.embedder = embedder;
  return { lib, store };
}

describe('meaning search', () => {
  test('a question in words finds a name that shares none of them', async () => {
    const plain = index(null);
    expect(await plain.lib.lookup('merge two streams')).toBe('Nothing in the library index matches "merge two streams" (java).');
    const smart = index(fakeEmbedder());
    const out = await smart.lib.lookup('merge two streams');
    expect(out.split('\n')[1]).toContain('zipWith');
  });

  test('full-text hits stay in the answer, fused with meaning hits', async () => {
    const { lib } = index(fakeEmbedder());
    const out = await lib.lookup('filter stream');
    expect(out.split('\n')[1]).toContain('filter');
  });

  test('vectors are stored once: the second query embeds only the query', async () => {
    const calls: string[][] = [];
    const { lib, store } = index(fakeEmbedder(calls));
    await lib.lookup('merge two streams');
    expect(store.unembedded(10)).toEqual([]);
    calls.length = 0;
    await lib.lookup('keep matching items');
    expect(calls).toEqual([['keep matching items']]);
  });

  test('a failing embedder falls back to full-text search', async () => {
    const { lib } = index({
      embed: async () => {
        throw new Error('down');
      },
    });
    expect(await lib.lookup('filter')).toContain('filter');
  });

  test('embedAll embeds everything and stops when the run ends', async () => {
    const { lib, store } = index(fakeEmbedder());
    expect(await lib.embedAll()).toBe(3);
    const closed = index(fakeEmbedder());
    closed.lib.close();
    expect(await embedPending(new Store(':memory:'), fakeEmbedder(), 10, () => true)).toBe(0);
    expect(store.vectors().length).toBe(3);
  });
});

describe('embedding helpers', () => {
  test('the endpoint is OpenAI-shaped, vectors come back in input order and normalized', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const http = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ data: [{ index: 1, embedding: [0, 2] }, { index: 0, embedding: [3, 4] }] }));
    }) as unknown as typeof fetch;
    expect(embedderFromEnv({})).toBeNull();
    const e = embedderFromEnv({ ANU_EMBED_URL: 'http://localhost:8080/v1/', ANU_EMBED_MODEL: 'bge', ANU_EMBED_KEY: 'k' }, http)!;
    const [a, b] = await e.embed(['x', 'y']);
    expect([...a].map((x) => +x.toFixed(2))).toEqual([0.6, 0.8]);
    expect([...b]).toEqual([0, 1]);
    expect(seen!.url).toBe('http://localhost:8080/v1/embeddings');
    expect(JSON.parse(String(seen!.init.body))).toEqual({ model: 'bge', input: ['x', 'y'] });
    expect((seen!.init.headers as Record<string, string>).Authorization).toBe('Bearer k');
  });

  test('nearest ignores vectors from another model; fusion rewards agreement', () => {
    const v = (...x: number[]) => Float32Array.from(x);
    expect(nearestIds([{ id: 1, vec: v(1, 0) }, { id: 2, vec: v(0, 1) }, { id: 3, vec: v(1, 0, 0) }], v(0.1, 0.9), 5)).toEqual([2, 1]);
    expect(fuse([[1, 2, 3], [3, 1]])).toEqual([1, 3, 2]);
  });

  test('a symbol is embedded with its place, split name and signature', () => {
    expect(symText(ROWS[0])).toBe('java io.reactivex.Observable zip With: Observable zipWith(ObservableSource, BiFunction)');
  });
});
