// Builds the library index from a sandbox image and times a few lookups. Usage:
//   ANU_LIB_EXEC="docker run --rm --network none parmanu-polyglot:1" bun scripts/libindex-smoke.ts <dir-with-manifests> [query...]
import { LibIndex } from '../src/libindex/index';

const root = process.argv[2];
const lib = await LibIndex.open(root, { ledger: { append: (t: string, d: unknown) => console.log('ledger', t, JSON.stringify(d)) } as never });
if (!lib) throw new Error('no index');
let t = Date.now();
await lib.warm();
console.log(`warm ${Date.now() - t} ms; langs ${lib.langs.join(',')}; symbols ${lib.store.count()}`);
for (const q of process.argv.slice(3)) {
  t = Date.now();
  const out = await lib.lookup(q);
  console.log(`\n=== ${q} (${Date.now() - t} ms)\n${out.slice(0, 900)}`);
}
lib.close();
