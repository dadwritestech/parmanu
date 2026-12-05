import { expect, test } from 'bun:test';
import { askUserTool, noteTool, skillTool } from '../../src/tools/meta';
import { makeCtx } from '../helpers/ctx';
import { makeRepo } from '../helpers/repo';

test('ask_user raises a model_asked trigger and returns the answer', async () => {
  let seen: any;
  const ctx = makeCtx(makeRepo({}), {
    ask: async (t) => {
      seen = t;
      return { text: 'use snake_case', auto: false };
    },
  });
  const out = await askUserTool.run({ question: 'Which naming style?', options: ['snake_case', 'camelCase'] }, ctx);
  expect(seen.kind).toBe('model_asked');
  expect(seen.default).toBe('snake_case');
  expect(out).toBe('The user answered: use snake_case');
});

test('ask_user passes the automatic reply through unchanged', async () => {
  const out = await askUserTool.run({ question: 'Q?' }, makeCtx(makeRepo({})));
  expect(out).toStartWith('No human available. Proceed with:');
});

test('note appends to the ledger', async () => {
  const ctx = makeCtx(makeRepo({}));
  await noteTool.run({ text: 'add() lives in math.js' }, ctx);
  expect(ctx.ledger.ofType('note')[0].text).toBe('add() lives in math.js');
});

test('skill loads by name or reports the unknown name', async () => {
  const ctx = makeCtx(makeRepo({}), { loadSkill: (n) => (n === 'tdd' ? 'Write the test first.' : null) });
  expect(await skillTool.run({ name: 'tdd' }, ctx)).toBe('Write the test first.');
  await expect(skillTool.run({ name: 'nope' }, ctx)).rejects.toThrow('unknown skill');
});
