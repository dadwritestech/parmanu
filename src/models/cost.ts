/** US dollars for a usage at per-million-token rates; cache hits are part of prompt and billed at cacheRead. */
export function costOf(u: { prompt: number; completion: number; cacheHit?: number }, cost?: { input: number; output: number; cacheRead?: number }): number {
  if (!cost) return 0;
  const hit = Math.min(u.cacheHit ?? 0, u.prompt);
  return ((u.prompt - hit) * cost.input + hit * (cost.cacheRead ?? cost.input) + u.completion * cost.output) / 1_000_000;
}

export function formatCost(usd: number): string {
  if (usd > 0 && usd < 0.01) return '<$0.01';
  return `$${usd.toFixed(2)}`;
}
