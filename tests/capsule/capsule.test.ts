import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCapsule, type CapsuleOptions } from '../../src/capsule/capsule';
import type { ToolSchema } from '../../src/llm/types';
import { ALL_TOOLS } from '../../src/tools';
import { makeCtx } from '../helpers/ctx';
import { call, FakeLLM, say } from '../helpers/fake-llm';
import { makeRepo } from '../helpers/repo';

const FINISH: ToolSchema = { name: 'done', description: 'finish', parameters: { type: 'object', properties: {} } };

function opts(llm: FakeLLM, root: string, over: Partial<CapsuleOptions> = {}): CapsuleOptions {
  return {
    llm,
    brief: { system: 'sys', user: 'do the thing' },
    tools: ALL_TOOLS,
    finish: FINISH,
    ctx: makeCtx(root),
    budget: { maxTurns: 6, ctxTarget: 8000, deadline: Date.now() + 60_000 },
    label: 'test',
    ...over,
  };
}

describe('runCapsule', () => {
  test('runs tools and finishes', async () => {
    const root = makeRepo({ 'a.js': 'x = 1\n' });
    const llm = new FakeLLM([call('edit', { path: 'a.js', old: 'x = 1', new: 'x = 2' }), call('done', { summary: 'ok' })]);
    const r = await runCapsule(opts(llm, root));
    expect(r.status).toBe('finished');
    expect(r.finishArgs).toEqual({ summary: 'ok' });
    expect(r.turns).toBe(2);
    expect(readFileSync(join(root, 'a.js'), 'utf8')).toBe('x = 2\n');
    // The second request carries the tool result for the edit.
    const last = llm.requests[1].messages.at(-1)!;
    expect(last).toMatchObject({ role: 'tool', content: 'edited a.js' });
    expect(llm.requests[0].tools!.map((t) => t.name)).toContain('give_up');
  });

  test('tool errors and unknown tools are reported back, not thrown', async () => {
    const llm = new FakeLLM([call('read', { path: 'missing.txt' }), call('fly'), call('done')]);
    const r = await runCapsule(opts(llm, makeRepo({})));
    expect(r.status).toBe('finished');
    expect(llm.requests[1].messages.at(-1)!.content).toContain('Error: file not found');
    expect(llm.requests[2].messages.at(-1)!.content).toContain('Unknown tool "fly"');
  });

  test('nudges when the reply has no tool call', async () => {
    const llm = new FakeLLM([say('I will now edit the file.'), call('done')]);
    const r = await runCapsule(opts(llm, makeRepo({})));
    expect(r.status).toBe('finished');
    expect(llm.requests[1].messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('exactly one tool call') });
  });

  test('a reply cut off at the token limit is not added to history and gets its own nudge', async () => {
    const llm = new FakeLLM([{ content: '', truncated: true }, call('done')]);
    const root = makeRepo({});
    const r = await runCapsule(opts(llm, root));
    expect(r.status).toBe('finished');
    const msgs = llm.requests[1].messages;
    expect(msgs.some((m) => m.role === 'assistant')).toBe(false);
    expect(msgs.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('token limit') });
    const ev = readFileSync(join(root, '.anu', 'test', 'ledger.jsonl'), 'utf8');
    expect(ev).toContain('"truncated":true');
  });

  test('validateFinish rejects bad finish args and the model can repair them', async () => {
    const llm = new FakeLLM([call('done', { summary: '' }), call('done', { summary: 'fixed' })]);
    const r = await runCapsule(
      opts(llm, makeRepo({}), { validateFinish: (a) => (a.summary ? null : 'summary is empty') }),
    );
    expect(r.status).toBe('finished');
    expect(r.finishArgs).toEqual({ summary: 'fixed' });
    expect(llm.requests[1].messages.at(-1)!.content).toContain('Rejected: summary is empty');
  });

  test('give_up ends the capsule with the reason', async () => {
    const r = await runCapsule(opts(new FakeLLM([call('give_up', { reason: 'no such API' })]), makeRepo({})));
    expect(r).toMatchObject({ status: 'gave_up', reason: 'no such API', turns: 1 });
  });

  test('stops on a stall', async () => {
    const root = makeRepo({ 'a.txt': 'a' });
    const llm = new FakeLLM([call('read', { path: 'a.txt' }), call('read', { path: 'a.txt' }), call('read', { path: 'a.txt' })]);
    const r = await runCapsule(opts(llm, root));
    expect(r.status).toBe('stalled');
    expect(r.turns).toBe(3);
  });

  test('stops at the turn budget', async () => {
    const root = makeRepo({ 'a.txt': 'a', 'b.txt': 'b' });
    const llm = new FakeLLM([call('read', { path: 'a.txt' }), call('read', { path: 'b.txt' })]);
    const r = await runCapsule(opts(llm, root, { budget: { maxTurns: 2, ctxTarget: 8000, deadline: Date.now() + 60_000 } }));
    expect(r.status).toBe('budget');
  });

  test('with finishOnLastTurn, the last turn offers only the finish tool and says so', async () => {
    const root = makeRepo({ 'a.txt': 'a' });
    const llm = new FakeLLM([call('read', { path: 'a.txt' }), call('done', { summary: 'ok' })]);
    const r = await runCapsule(opts(llm, root, { finishOnLastTurn: true, budget: { maxTurns: 2, ctxTarget: 8000, deadline: Date.now() + 60_000 } }));
    expect(r.status).toBe('finished');
    expect(llm.requests[0].tools!.map((t) => t.name)).toContain('read');
    expect(llm.requests[1].tools!.map((t) => t.name)).toEqual(['done']);
    expect(llm.requests[1].messages.at(-1)).toMatchObject({ role: 'user' });
    expect(String(llm.requests[1].messages.at(-1)!.content)).toContain('last turn');
  });

  test('the result carries a short trail of the tool calls, with the last check output', async () => {
    const root = makeRepo({ 'a.txt': 'a' });
    const llm = new FakeLLM([call('read', { path: 'a.txt' }), call('bash', { cmd: 'echo checked' }), call('read', { path: 'a.txt', offset: 1 })]);
    const r = await runCapsule(opts(llm, root, { budget: { maxTurns: 3, ctxTarget: 8000, deadline: Date.now() + 60_000 } }));
    expect(r.status).toBe('budget');
    expect(r.trail.length).toBe(3);
    expect(r.trail[0]).toContain('read');
    expect(r.trail[0]).toContain('a.txt');
    expect(r.trail[1]).toContain('echo checked');
    expect(r.lastBash).toContain('checked');
  });

  test('stops at the deadline before calling the model', async () => {
    const llm = new FakeLLM([]);
    const r = await runCapsule(opts(llm, makeRepo({}), { budget: { maxTurns: 5, ctxTarget: 8000, deadline: Date.now() - 1 } }));
    expect(r.status).toBe('budget');
    expect(llm.requests.length).toBe(0);
  });

  test('logs capsule_start, tool_call and capsule_end', async () => {
    const o = opts(new FakeLLM([call('glob', { pattern: '*' }), call('done')]), makeRepo({ 'a.txt': '' }));
    await runCapsule(o);
    expect(o.ctx.ledger.all().map((r) => r.t)).toEqual(['capsule_start', 'tool_call', 'tool_call', 'capsule_end']);
  });

  test('afterEdit runs after a successful edit and its result is added to that tool output, not after reads', async () => {
    const root = makeRepo({ 'a.js': 'x = 1\n' });
    const llm = new FakeLLM([call('read', { path: 'a.js' }), call('edit', { path: 'a.js', old: 'x = 1', new: 'x = 2' }), call('done', {})]);
    let runs = 0;
    const r = await runCapsule(
      opts(llm, root, {
        afterEdit: async () => {
          runs++;
          return 'CHECK: 1 failed';
        },
      }),
    );
    expect(runs).toBe(1);
    expect(llm.requests[1].messages.at(-1)!.content).not.toContain('CHECK');
    expect(llm.requests[2].messages.at(-1)!.content).toContain('edited a.js\n\nCHECK: 1 failed');
    expect(r.lastBash).toContain('CHECK: 1 failed');
  });
});
