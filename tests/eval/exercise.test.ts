import { expect, test } from 'bun:test';
import { buildPrompt, listExercises } from '../../src/eval/exercise';
import { makeBench } from '../helpers/bench';

test('listExercises reads every language and keeps only solution files', () => {
  const all = listExercises(makeBench());
  expect(all.map((e) => e.id)).toEqual(['java/leap', 'javascript/bob', 'python/two-fer', 'rust/hello']);
  const rust = all.find((e) => e.id === 'rust/hello')!;
  expect(rust).toMatchObject({ lang: 'rust', name: 'hello', solution: ['src/lib.rs'], test: ['tests/hello.rs'] });
  expect(all.find((e) => e.id === 'java/leap')!.solution).toEqual(['src/main/java/Leap.java']);
});

test('buildPrompt joins the docs and adds the aider addendum with basenames', () => {
  const all = listExercises(makeBench());
  const bob = buildPrompt(all.find((e) => e.id === 'javascript/bob')!);
  expect(bob).toStartWith('# Introduction\n\nBob is a teenager.\n# Instructions\n\nAnswer like Bob.\n');
  expect(bob).toContain('\n####\n\nUse the above instructions to modify the supplied files: bob.js\n');
  expect(bob).toEndWith("Only use standard libraries, don't suggest installing any packages.\n");
  const leap = buildPrompt(all.find((e) => e.id === 'java/leap')!);
  expect(leap).toContain('# Instructions append\n\nUse Java.\n');
  expect(leap).toContain('modify the supplied files: Leap.java\n');
});
