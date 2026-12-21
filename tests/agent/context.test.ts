import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { type AgentDeps, runAgent } from '../../src/agent/agent';
import { pruneHistory } from '../../src/agent/session';
import { HeadlessAsker } from '../../src/ask/asker';
import { Ledger } from '../../src/ledger/ledger';
import { ContextOverflowError } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';
import type { ChatRequest, ChatResult, LLM, Message, ToolCall } from '../../src/llm/types';
import { fixtureFiles, makeRepo } from '../helpers/repo';

let n = 0;
type Reply = Partial<ChatResult> | ((req: ChatRequest) => Partial<ChatResult>);
const calls = (...cs: Array<[string, Record<string, unknown>]>): Reply => ({
  toolCalls: cs.map(([name, args]): ToolCall => ({ id: `c${++n}`, name, args })),
});
const CHECK = 'node --test test-math.js';
const FIX: [string, Record<string, unknown>] = ['edit', { path: 'math.js', old: 'return a - b;', new: 'return a + b;' }];
const FINISH: [string, Record<string, unknown>] = ['finish', { summary: 'fixed add' }];

class Model implements LLM {
  requests: ChatRequest[] = [];
  compactions = 0;
  failCompaction = false;
  constructor(private script: Reply[]) {}
  async chat(req: ChatRequest): Promise<ChatResult> {
    this.requests.push(structuredClone(req));
    const base = { content: '', toolCalls: [], parseFailures: 0, usage: { prompt: 0, completion: 5 } };
    const last = req.messages.at(-1);
    if (last?.role === 'user' && last.content.startsWith('Your context is nearly full')) {
      this.compactions++;
      if (this.failCompaction) throw new ContextOverflowError('HTTP 400', 4000);
      return { ...base, content: '## Requirements checklist\n- [ ] add adds\n## Next steps\nEdit math.js.' };
    }
    const r = this.script.shift();
    if (!r) throw new Error(`script ran out at request ${this.requests.length}`);
    return { ...base, ...(typeof r === 'function' ? r(req) : r) };
  }
}

function setup(files: Record<string, string> = fixtureFiles('js-add'), window = 32768) {
  const root = makeRepo(files);
  const dir = join(root, '.anu', 'runs', 'r1');
  const ledger = new Ledger(join(dir, 'ledger.jsonl'));
  const deps = (llm: LLM): AgentDeps => ({
    root, llm, profile: profileFor('fake-model'), asker: new HeadlessAsker(), ledger, wallMs: 120_000,
    includeGlobal: false, window, sessionPath: join(dir, 'session.jsonl'),
  });
  return { root, ledger, deps };
}

test('pruneHistory elides old big write/heredoc args, old prose and old tool output, and keeps the last turns whole', () => {
  const page = '<div>x</div>\n'.repeat(600);
  const prose = 'I think the bug is here. '.repeat(200);
  const turn = (i: number): Message[] => [
    { role: 'assistant', content: prose, toolCalls: [{ id: `w${i}`, name: 'write', args: { path: 'index.html', content: page } }] },
    { role: 'tool', toolCallId: `w${i}`, content: 'T'.repeat(9000) },
  ];
  const msgs: Message[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'TASK '.repeat(2000) }, ...turn(1), ...turn(2), ...turn(3), ...turn(4)];
  const out = pruneHistory(msgs, 2);
  expect(out[0]).toBe(msgs[0]);
  expect(out[1]).toBe(msgs[1]); // the user's ask is never cut
  const old = out[2]!;
  expect(old.content.length).toBeLessThan(1000);
  const arg = old.toolCalls![0]!.args.content as string;
  expect(arg.length).toBeLessThan(800);
  expect(arg).toMatch(/elided.*read/i);
  expect(old.toolCalls![0]!.args.path).toBe('index.html');
  expect(out[3]!.content.length).toBeLessThan(2000);
  // last two turns untouched
  expect(out.slice(-4)).toEqual(msgs.slice(-4));
  expect(msgs[2]!.toolCalls![0]!.args.content).toBe(page); // input untouched
});

test('a growing window is pruned first; the LLM handover only runs when pruning is not enough', async () => {
  const page = (i: number) => `<!-- v${i} -->\n` + '<p>lorem ipsum dolor</p>\n'.repeat(400);
  const s = setup(fixtureFiles('js-add'), 16_000);
  const writes = Array.from({ length: 8 }, (_, i) => calls(['write', { path: `page${i}.html`, content: page(i) }]));
  const m = new Model([...writes, calls(FIX), calls(FINISH)]);
  const res = await runAgent(s.deps(m), 'Fix add in math.js');
  expect(res.status).toBe('done');
  expect(s.ledger.ofType('loop_pass')).toHaveLength(0);
  const modes = s.ledger.ofType('compact').map((c) => c.reason);
  expect(modes).toContain('prune');
  expect(m.compactions).toBe(0);
});

test('a context-overflow 400 shrinks the budget to the server window, compacts and retries the turn', async () => {
  const s = setup();
  let threw = 0;
  const m = new Model([
    calls(['set_check', { cmd: CHECK }]),
    () => { threw++; throw new ContextOverflowError('LLM request rejected: HTTP 400', 16_384, 17_000); },
    calls(FIX),
    calls(FINISH),
  ]);
  const res = await runAgent(s.deps(m), 'Fix add in math.js');
  expect(threw).toBe(1);
  expect(res).toMatchObject({ status: 'done', verified: true });
  expect(s.ledger.ofType('context_overflow')[0]).toMatchObject({ nCtx: 16_384 });
  expect(m.compactions).toBe(1);
  // after the overflow every request is sized for the real 16k window
  const after = m.requests.slice(m.requests.findIndex((r) => r.messages.at(-1)?.content.startsWith('Your context')) + 1);
  for (const r of after) expect(r.maxTokens!).toBeLessThanOrEqual(Math.floor(16_384 * 0.2));
});

test('an overflowing handover call falls back to the harness facts and the run continues', async () => {
  const s = setup();
  const m = new Model([
    calls(['set_check', { cmd: CHECK }]),
    () => { throw new ContextOverflowError('HTTP 400', 16_384); },
    calls(FIX),
    calls(FINISH),
  ]);
  m.failCompaction = true;
  const res = await runAgent(s.deps(m), 'Fix add in math.js');
  expect(res).toMatchObject({ status: 'done', verified: true });
  const head = m.requests.find((r) => r.messages[1]?.content.includes('Facts recorded by the harness'))!;
  expect(head.messages[1]!.content).toMatch(/read .* again/i);
});

test('repeated overflows end the run as infra_error instead of looping', async () => {
  const s = setup();
  const boom = () => { throw new ContextOverflowError('HTTP 400', 16_384); };
  const m = new Model([calls(['set_check', { cmd: CHECK }]), ...Array.from({ length: 20 }, () => boom)]);
  const res = await runAgent(s.deps(m), 'Fix add in math.js');
  expect(res.status).toBe('infra_error');
  expect(m.requests.length).toBeLessThan(15);
});

test('the plan tool keeps a checklist that survives compaction at the top of the handover', async () => {
  const big = Array.from({ length: 400 }, (_, i) => `line ${i} ${'x'.repeat(60)}`).join('\n');
  const s = setup({ ...fixtureFiles('js-add'), 'notes.txt': big }, 6000);
  const reads = Array.from({ length: 8 }, (_, i) => calls(['read', { path: 'notes.txt', offset: i * 50 + 1, limit: 50 }]));
  const m = new Model([
    calls(['plan', { items: [{ step: 'make add return the sum', done: false }, { step: 'run the check', done: false }] }]),
    calls(['set_check', { cmd: CHECK }]),
    ...reads,
    calls(['plan', { items: [{ step: 'make add return the sum', done: true }, { step: 'run the check', done: false }] }]),
    ...Array.from({ length: 8 }, (_, i) => calls(['read', { path: 'notes.txt', offset: i * 50 + 1, limit: 50 }])),
    calls(FIX),
    calls(FINISH),
  ]);
  const res = await runAgent(s.deps(m), 'Fix add in math.js');
  expect(res).toMatchObject({ status: 'done', verified: true });
  const planOut = m.requests[1]!.messages.at(-1)!.content;
  expect(planOut).toContain('[ ] make add return the sum');
  const heads = m.requests.filter((r) => r.messages[1]?.content.includes('Facts recorded by the harness'));
  expect(heads.length).toBeGreaterThan(0);
  expect(heads.at(-1)!.messages[1]!.content).toContain('[x] make add return the sum');
});
