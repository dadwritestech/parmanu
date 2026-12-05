import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A repo with one ledger per run under .anu/runs, each a list of records. */
export function repoWithRuns(runs: Record<string, Array<Record<string, unknown>>>): string {
  const root = mkdtempSync(join(tmpdir(), 'parmanu-learn-'));
  for (const [id, recs] of Object.entries(runs)) {
    mkdirSync(join(root, '.anu', 'runs', id), { recursive: true });
    writeFileSync(join(root, '.anu', 'runs', id, 'ledger.jsonl'), recs.map((r) => JSON.stringify({ ts: 1, ...r })).join('\n') + '\n');
  }
  return root;
}
