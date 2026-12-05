import { createHash } from 'node:crypto';
import { type Exercise, LANGS, type Lang } from './exercise';

export const SPLIT_SEED = 'parmanu-polyglot-v1';

/** 45 dev exercises spread over the 225 in proportion, by largest remainder. */
export const DEV_QUOTA: Record<Lang, number> = { cpp: 5, go: 8, java: 9, javascript: 10, python: 7, rust: 6 };

export type Split = 'dev' | 'heldout';

const rank = (id: string) => createHash('sha256').update(`${SPLIT_SEED}:${id}`).digest('hex');

export function devIds(exercises: Exercise[]): Set<string> {
  const dev = new Set<string>();
  for (const lang of LANGS) {
    const ranked = exercises
      .filter((e) => e.lang === lang)
      .map((e) => ({ id: e.id, r: rank(e.id) }))
      .sort((a, b) => (a.r < b.r ? -1 : a.r > b.r ? 1 : 0));
    for (const x of ranked.slice(0, DEV_QUOTA[lang])) dev.add(x.id);
  }
  return dev;
}

export function pickSplit(exercises: Exercise[], split: Split | 'all'): Exercise[] {
  if (split === 'all') return exercises;
  const dev = devIds(exercises);
  return exercises.filter((e) => (split === 'dev') === dev.has(e.id));
}
