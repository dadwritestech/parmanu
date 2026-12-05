import { expect, test } from 'bun:test';
import { type Exercise, LANGS, type Lang } from '../../src/eval/exercise';
import { DEV_QUOTA, devIds, pickSplit } from '../../src/eval/split';

const fake = (lang: Lang, n: number): Exercise[] =>
  Array.from({ length: n }, (_, i) => ({ lang, name: `ex${i}`, id: `${lang}/ex${i}`, dir: '', solution: [], test: [], example: [] }));

const ALL = [...fake('cpp', 26), ...fake('go', 39), ...fake('java', 47), ...fake('javascript', 49), ...fake('python', 34), ...fake('rust', 30)];

test('dev has the quota per language, 45 in total', () => {
  expect(Object.values(DEV_QUOTA).reduce((a, b) => a + b, 0)).toBe(45);
  const dev = pickSplit(ALL, 'dev');
  expect(dev.length).toBe(45);
  for (const lang of LANGS) expect(dev.filter((e) => e.lang === lang).length).toBe(DEV_QUOTA[lang]);
  expect(pickSplit(ALL, 'heldout').length).toBe(180);
  expect(pickSplit(ALL, 'all').length).toBe(225);
});

test('dev and heldout do not overlap', () => {
  const dev = new Set(pickSplit(ALL, 'dev').map((e) => e.id));
  expect(pickSplit(ALL, 'heldout').some((e) => dev.has(e.id))).toBe(false);
});

test('the split does not depend on input order', () => {
  const a = [...devIds(ALL)].sort();
  const b = [...devIds([...ALL].reverse())].sort();
  expect(a).toEqual(b);
});

test('a language with fewer exercises than its quota puts them all in dev', () => {
  expect(pickSplit(fake('go', 3), 'dev').length).toBe(3);
});
