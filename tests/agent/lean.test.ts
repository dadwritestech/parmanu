import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AgentDeps, DEFAULT_THINK, LEAN_THINK, runAgent, specAuditFromEnv, thinkFromEnv, turnLimit } from '../../src/agent/agent';
import { pruneHistory } from '../../src/agent/session';
import { HeadlessAsker } from '../../src/ask/asker';
import { Ledger } from '../../src/ledger/ledger';
import { OpenAIClient } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';

import { harnessFromEnv } from '../../src/runtime/deps';
import { fixtureFiles, makeRepo } from '../helpers/repo';

const reply = (name: string, args: Record<string, unknown>, id: string) => ({
  status: 200,
  body: { choices: [{ message: { content: '', reasoning_content: `why ${id}`, tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }] } }], usage: {} },
});

/** Twelve reads by default (enough to earn the stall note), then the fix and finish, through the real client. */
async function run(lean: boolean, reads = 12) {
  const root = makeRepo(fixtureFiles('js-add'));
  const dir = join(root, '.anu', 'runs', 'r1');
  const script = [
    ...Array.from({ length: reads }, (_, i) => reply('read', { path: 'math.js', offset: i + 1 }, `r${i}`)),
    reply('set_check', { cmd: 'node --test test-math.js' }, 'c'),
    reply('edit', { path: 'math.js', old: 'return a - b;', new: 'return a + b;' }, 'e'),
    reply('finish', { summary: 'fixed' }, 'f'),
  ];
  const bodies: any[] = [];
  const profile = profileFor('qwen3.8-27b');
  const llm = new OpenAIClient({
    baseUrl: 'http://x/v1',
    profile,
    fetchFn: (async (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      const r = script.shift()!;
      return new Response(JSON.stringify(r.body), { status: r.status });
    }) as unknown as typeof fetch,
  });
  const deps: AgentDeps = { root, llm, profile, ledger: new Ledger(join(dir, 'ledger.jsonl')), asker: new HeadlessAsker(), window: 32768, sessionPath: join(dir, 'session.jsonl'), lean, design: null, wallMs: 60_000, includeGlobal: false };
  const res = await runAgent(deps, 'fix add');
  const ledger = readFileSync(join(dir, 'ledger.jsonl'), 'utf8');
  return { res, bodies, ledger };
}

test('a lean run sends every earlier thought back and is never nudged', async () => {
  const { res, bodies, ledger } = await run(true);
  expect(res.status).toBe('done');
  const last = bodies.at(-1).messages.filter((m: any) => m.role === 'assistant');
  expect(last.map((m: any) => m.reasoning_content)).toEqual([...Array.from({ length: 12 }, (_, i) => `why r${i}`), 'why c', 'why e']);
  expect(bodies[3].thinking_budget_tokens).toBe(LEAN_THINK.routine);
  expect(ledger).not.toContain('"nudge"');
});

test('a normal run still drops thoughts and is nudged', async () => {
  const { bodies, ledger } = await run(false);
  expect(JSON.stringify(bodies)).not.toContain('reasoning_content');
  expect(bodies[3].thinking_budget_tokens).toBe(DEFAULT_THINK.routine);
  expect(ledger).toContain('"nudge"');
});

test('a lean run is stopped by the clock, not at 150 turns', async () => {
  const { res } = await run(true, 170);
  expect(res.status).toBe('done');
}, 60_000);

test('the turn limit: 400 for a lean or looped run, 150 otherwise', () => {
  expect(turnLimit({ lean: true })).toBe(400);
  expect(turnLimit({ looper: true })).toBe(400);
  expect(turnLimit({})).toBe(150);
  expect(turnLimit({ lean: true, maxTurns: 7 })).toBe(7);
});

test('ANU_LEAN sets the budgets and turns the design switch and audit off', () => {
  expect(thinkFromEnv({ ANU_LEAN: '1' })).toEqual(LEAN_THINK);
  expect(thinkFromEnv({ ANU_LEAN: '1', ANU_THINK: '9,8' })).toEqual({ deep: 9, routine: 8 });
  expect(specAuditFromEnv({ ANU_LEAN: '1' })).toBe(false);
  expect(specAuditFromEnv({})).toBe(true);
  expect(harnessFromEnv({ ANU_LEAN: '1', ANU_DESIGN: '1' })).toMatchObject({ lean: true, design: null });
  expect(harnessFromEnv({ ANU_DESIGN: '1' }).design).not.toBeNull();
});

test('pruning drops old thoughts and keeps recent ones', () => {
  const a = (r: string) => ({ role: 'assistant' as const, content: 'x', reasoning: r });
  const out = pruneHistory([{ role: 'user', content: 'task' }, a('old'), a('new')], 1);
  expect(out.map((m) => m.reasoning)).toEqual([undefined, undefined, 'new']);
});
