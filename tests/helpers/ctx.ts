import { join } from 'node:path';
import { Ledger } from '../../src/ledger/ledger';
import type { ToolContext } from '../../src/tools/types';

export function makeCtx(root: string, over: Partial<ToolContext> = {}): ToolContext {
  return {
    root,
    ledger: new Ledger(join(root, '.anu', 'test', 'ledger.jsonl')),
    edits: [],
    shellTimeoutMs: 20_000,
    ask: async (t) => ({ text: `No human available. Proceed with: ${t.default}`, choice: t.default, auto: true }),
    approveDestructive: async () => false,
    ...over,
  };
}
