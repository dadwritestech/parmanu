/** Levenshtein distance, case-insensitive. */
export function distance(a: string, b: string): number {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    const cur = [i];
    for (let j = 1; j <= t.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[t.length];
}

const commonPrefix = (a: string, b: string) => {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  let i = 0;
  while (i < s.length && i < t.length && s[i] === t[i]) i++;
  return i;
};

/**
 * How close `cand` is to the missing `want`; lower is closer.
 *
 * Arity names get their own rule: libraries spell a two-argument function `BiFunction`, `BiConsumer`, `BiPredicate`, and
 * models write `Function2`, `Consumer2` (h2h java/hangman: `io.reactivex.functions.Function2` does not exist, `BiFunction`
 * does). Plain edit distance would rank `Function3` above `BiFunction`, which is the wrong advice.
 */
export function score(want: string, cand: string): number {
  if (cand === want) return -100;
  if (cand.toLowerCase() === want.toLowerCase()) return -50;
  const arity = want.match(/^(.*?)(2)$/);
  if (arity && cand === `Bi${arity[1]}`) return -40;
  const bi = want.match(/^Bi(.+)$/);
  if (bi && cand === `${bi[1]}2`) return -40;
  const d = distance(want, cand);
  const p = commonPrefix(want, cand);
  // Substring matches (`pushback` in `push_back` after stripping, `thread_rng` in `thread_rng_x`) are strong hints.
  const norm = (x: string) => x.toLowerCase().replace(/_/g, '');
  const sub = norm(cand).includes(norm(want)) || norm(want).includes(norm(cand)) ? -2 : 0;
  return d - Math.min(p, 6) * 0.5 + sub;
}

/** The names closest to `want`, best first, dropping ones too far off to be a plausible intended name. */
export function nearest(want: string, names: string[], k = 5): string[] {
  const uniq = [...new Set(names)].filter((n) => n !== want);
  const max = Math.max(3, Math.ceil(want.length * 0.6));
  return uniq
    .map((n) => ({ n, s: score(want, n) }))
    .filter((x) => x.s <= max)
    .sort((a, b) => a.s - b.s || a.n.length - b.n.length || a.n.localeCompare(b.n))
    .slice(0, k)
    .map((x) => x.n);
}
