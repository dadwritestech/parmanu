import { describe, expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAgent } from '../../src/agent/agent';
import { cleanPlan, MAX_PLAN_CHARS, PLAN_TURNS, planPrompt } from '../../src/agent/planner';
import { HeadlessAsker } from '../../src/ask/asker';
import { Ledger } from '../../src/ledger/ledger';
import { profileFor } from '../../src/llm/profiles';
import { planTask, savedPlan } from '../../src/runtime/planning';
import { call, FakeLLM, say, type Turn } from '../helpers/fake-llm';
import { makeRepo } from '../helpers/repo';

const PLAN = `## Shape\nindex.html holds all of it. ${'state.cards is an array of {id, title, column}. '.repeat(6)}\n## Steps\n1. Columns. Check: three show.`;
const TASK = 'Implement the project described in TASK.md.';
const files = { 'TASK.md': 'Build a board with three columns.\n' };

/** A router that holds one model at a time and writes down what happened to it. */
function router(loaded: string[], log: string[]): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/models/unload')) {
      const id = JSON.parse(String(init!.body)).model;
      log.push(`unload ${id}`);
      loaded.splice(loaded.indexOf(id), 1);
      return Response.json({});
    }
    return Response.json({ data: ['big', 'small', 'other'].map((id) => ({ id, status: { value: loaded.includes(id) ? 'loaded' : 'unloaded' } })) });
  }) as unknown as typeof fetch;
}

function setup(env: Record<string, string>, script: Turn[] = [], loaded: string[] = []) {
  const root = makeRepo(files);
  const runDir = join(root, '.anu', 'runs', 'r1');
  const ledger = new Ledger(join(runDir, 'ledger.jsonl'));
  const log: string[] = [];
  const errs: string[] = [];
  const llm = new FakeLLM(script.map((t) => (req) => (log.push('ask'), typeof t === 'function' ? t(req) : t)));
  const full = { ANU_HOME: join(root, 'home'), ANU_API_KEY: 'k', ...env };
  const go = () => planTask({ root, task: TASK, env: full, model: 'small', baseUrl: 'http://x/v1', runDir, ledger, err: (s) => errs.push(s), llm, fetchFn: router(loaded, log) });
  return { root, runDir, ledger, log, errs, llm, go, loaded };
}

describe('planner', () => {
  test('the planner gets the documents the task names, and is told to write no code', () => {
    const p = planPrompt(makeRepo(files), TASK);
    expect(p.user).toContain('three columns');
    expect(p.system).toContain('No code');
    expect(planPrompt(makeRepo(files), 'see ../TASK.md and /etc/x.md').user).not.toContain('three columns');
  });
  test('it reads with read-only tools, then its answer is the plan, saved with the run', async () => {
    const s = setup({ ANU_PLANNER: 'big' }, [call('read', { path: 'TASK.md' }), call('write', { path: 'x', content: 'y' }), say(PLAN)]);
    expect(await s.go()).toBe(PLAN);
    expect(savedPlan(s.runDir)).toBe(PLAN);
    expect(existsSync(join(s.root, 'x'))).toBe(false);
    expect(s.llm.requests[2]!.messages.map((m) => m.content).join('\n')).toContain('no tool named write');
    expect(s.ledger.ofType('planned')[0]).toMatchObject({ from: 'big', turns: 3, usage: { prompt: 30, completion: 15 } });
  });
  test('the builder leaves memory before the planner is asked, and the planner leaves after; others are not touched', async () => {
    const s = setup({ ANU_PLANNER: 'big' }, [(() => (s.loaded.push('big'), say(PLAN))) as Turn], ['small', 'other']);
    await s.go();
    expect(s.log).toEqual(['unload small', 'ask', 'unload big']);
    const kept = setup({ ANU_PLANNER: 'big', ANU_KEEP_LOADED: '1' }, [say(PLAN)], ['small']);
    await kept.go();
    expect(kept.log).toEqual(['ask']);
    const hosted = setup({ ANU_PLANNER: 'anthropic/some-model' }, [say(PLAN)], ['small']);
    await hosted.go();
    expect(hosted.log).toEqual(['ask']);
  });
  test('a planner that never stops reading is told to write; one that fails costs only the plan', async () => {
    const slow = setup({ ANU_PLANNER: 'big' }, [...Array.from({ length: PLAN_TURNS - 1 }, () => call('glob', { pattern: '*' })), say(PLAN)]);
    expect(await slow.go()).toBe(PLAN);
    expect(slow.llm.requests.at(-1)!.messages.at(-1)!.content).toContain('Write the complete plan now');
    const dead = setup({ ANU_PLANNER: 'big' }, []);
    expect(await dead.go()).toBeUndefined();
    expect(dead.ledger.ofType('plan_failed')).toHaveLength(1);
    expect(dead.errs.join('\n')).toContain('going on without a plan');
  });
  test('a plan file is used as it is, wins over a planner, and must exist', async () => {
    const s = setup({ ANU_PLAN_FILE: 'p.md', ANU_PLANNER: 'big' });
    writeFileSync(join(s.root, 'p.md'), `\`\`\`markdown\n${PLAN}\n\`\`\`\n`);
    expect(await s.go()).toBe(PLAN);
    expect(s.log).toEqual([]);
    await expect(setup({ ANU_PLAN_FILE: 'nope.md' }).go()).rejects.toThrow('no such plan file');
    expect(await setup({}).go()).toBeUndefined();
    expect(cleanPlan('ok')).toBeNull();
    expect(cleanPlan('x'.repeat(20_000))!.length).toBeLessThan(MAX_PLAN_CHARS + 10);
  });
  test('the builder has the plan in its first message, and again after its history is cut', async () => {
    const notes = Array.from({ length: 400 }, (_, i) => `line ${i} ${'x'.repeat(60)}`).join('\n');
    const root = makeRepo({ ...files, 'notes.txt': notes });
    const dir = join(root, '.anu', 'runs', 'r1');
    let reads = 0;
    const llm = new FakeLLM(
      Array.from({ length: 40 }, (): Turn => (req) => {
        if (req.messages.at(-1)!.content.startsWith('Your context is nearly full')) return say('## Next steps\nGo on.');
        return reads < 8 ? { ...call('read', { path: 'notes.txt', offset: reads++ * 50 + 1, limit: 50 }), usage: { prompt: 0, completion: 5 } } : call('finish', { summary: 'ok' });
      }),
    );
    await runAgent(
      { root, llm, profile: profileFor('fake'), asker: new HeadlessAsker(), ledger: new Ledger(join(dir, 'l.jsonl')), wallMs: 600_000, includeGlobal: false, window: 7000, sessionPath: join(dir, 'session.jsonl'), plan: PLAN },
      TASK,
    );
    expect(llm.requests[0]!.messages[1]!.content).toContain(PLAN);
    const after = llm.requests.filter((r) => r.messages.some((m) => m.content.includes('Handover note from earlier')));
    expect(after.length).toBeGreaterThan(0);
    expect(after[0]!.messages.map((m) => m.content).join('\n').split(PLAN)).toHaveLength(2);
  }, 30_000);
});
