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
      // Foreman plans are {id, text}; the agent's plan tool writes {step, done}.
      return (r.items as Array<{ id?: number; text?: string; step?: string; done?: boolean }>)
        .map((i) => (i.step !== undefined ? `  ${i.done ? '✓' : '·'} ${i.step}` : `  ${i.id}. ${i.text}`))
        .join('\n');
    case 'output_cut':
      return `  ✂ reply cut off at ${r.cap} tokens; limit now ${r.next}`;
    case 'transient_retry':
      return `  ⟳ server error (${r.error}); retry ${r.n} in ${Math.round(Number(r.waitMs) / 1000)}s`;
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
