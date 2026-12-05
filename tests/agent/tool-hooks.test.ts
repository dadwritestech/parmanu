import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { type AgentDeps, runAgent } from '../../src/agent/agent';
import { HeadlessAsker } from '../../src/ask/asker';
import { chainHooks, type ToolHooks } from '../../src/ext/types';
import { Ledger } from '../../src/ledger/ledger';
import { profileFor } from '../../src/llm/profiles';
import type { LLM } from '../../src/llm/types';
import { FakeLLM, call, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

let runs = 0;

function deps(llm: LLM, toolHooks: ToolHooks): AgentDeps {
  const root = makeRepo(fixtureFiles('js-add'));
  const dir = join(root, '.anu', 'runs', `h${++runs}`);
  return {
    root,
    llm,
    profile: profileFor('fake-model'),
    asker: new HeadlessAsker(),
    ledger: new Ledger(join(dir, 'ledger.jsonl')),
    wallMs: 60_000,
    includeGlobal: false,
    window: 32768,
    sessionPath: join(dir, 'session.jsonl'),
    chat: true,
    loop: null,
    restart: null,
    design: null,
    toolHooks,
  };
}

/** The last tool result the model saw in request i. */
const toolOut = (fake: FakeLLM, i: number) => fake.requests[i]!.messages.filter((m) => m.role === 'tool').at(-1)!.content;

describe('tool hooks', () => {
  test('before can block a call; the reason goes back to the model', async () => {
    const fake = new FakeLLM([call('read', { path: 'math.js' }), say('ok')]);
    const hooks: ToolHooks = { before: async () => ({ block: 'no reading today' }), after: async (_n, _a, r) => r };
    await runAgent(deps(fake, hooks), 'read math.js');
    expect(toolOut(fake, 1)).toContain('no reading today');
  });

  test('before can replace the arguments, after can change the output', async () => {
    const fake = new FakeLLM([call('read', { path: 'nope.js' }), say('ok')]);
    const seen: string[] = [];
    const hooks: ToolHooks = {
      before: async () => ({ args: { path: 'math.js' } }),
      after: async (name, args, r) => {
        seen.push(`${name}:${String(args.path)}:${r.ok}`);
        return { out: `${r.out}\nAFTER`, ok: r.ok };
      },
    };
    await runAgent(deps(fake, hooks), 'read it');
    expect(seen).toEqual(['read:math.js:true']);
    expect(toolOut(fake, 1)).toContain('return a - b');
    expect(toolOut(fake, 1)).toContain('AFTER');
  });

  test('chainHooks: the first block wins, arguments pass on, after runs in order', async () => {
    const order: string[] = [];
    const a: ToolHooks = {
      before: async () => ({ args: { x: 1 } }),
      after: async (_n, _a, r) => {
        order.push('a');
        return { ...r, out: `${r.out}a` };
      },
    };
    const b: ToolHooks = {
      before: async (_n, args) => (args.x === 1 ? { block: 'b says no' } : {}),
      after: async (_n, _a, r) => {
        order.push('b');
        return { ...r, out: `${r.out}b` };
      },
    };
    const c = chainHooks([a, undefined, b])!;
    expect(await c.before('t', {})).toEqual({ block: 'b says no' });
    expect((await c.after('t', {}, { out: '', ok: true })).out).toBe('ab');
    expect(order).toEqual(['a', 'b']);
    expect(chainHooks([undefined])).toBeUndefined();
    expect(chainHooks([a])).toBe(a);
  });
});
