import type { LedgerRecord } from './ledger/ledger';

/** One line of progress for a ledger record, or null when the record is not worth showing. */
export function formatProgress(r: LedgerRecord): string | null {
  switch (r.t) {
    case 'run_start':
      return `▶ ${r.model}: ${String(r.task).slice(0, 100)}`;
    case 'baseline':
      return `  baseline: \`${r.cmd}\` (${r.source}), exit code ${r.code}`;
    case 'capsule_start':
      return `● ${r.label}`;
    case 'tool_call':
      return `  ${r.ok ? '·' : '✗'} ${r.name} ${JSON.stringify(r.args).slice(0, 100)}`;
    case 'gate':
      return r.pass ? null : `  ✗ ${r.gate}: ${String(r.reason).split('\n')[0]}`;
    case 'false_claim':
      return '  ! false claim caught';
    case 'ask':
      return `? ${r.kind}: ${r.summary}`;
    case 'assumption':
      return `  → assumed: ${r.text}`;
    case 'plan':
    case 'replan':
      return (r.items as Array<{ id: number; text: string }>).map((i) => `  ${i.id}. ${i.text}`).join('\n');
    case 'step_done':
      return `  ✓ step ${r.id}`;
    case 'infra_error':
      return `✗ infrastructure error: ${r.message}`;
    case 'check':
      return `  ${r.code === 0 ? '✓' : '✗'} check exit ${r.code}`;
    case 'green':
      return '  ✓ check passes: checkpoint saved';
    case 'compact':
      return `  ⟳ compacted (${r.reason}): ${r.before} → ${r.after} tokens`;
    case 'resume':
      return `▶ resumed at turn ${r.turn} (window ${r.window})`;
    case 'restored_green':
      return `  ↺ restored the passing state from turn ${r.greenTurn}`;
    default:
      return null;
  }
}
