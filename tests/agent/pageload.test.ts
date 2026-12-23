import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AgentDeps, runAgent } from '../../src/agent/agent';
import { newErrors, pageLoadFromEnv } from '../../src/agent/pageload';
import { HeadlessAsker } from '../../src/ask/asker';
import type { LookResult } from '../../src/browser/look';
import { Ledger } from '../../src/ledger/ledger';
import { profileFor } from '../../src/llm/profiles';
import type { ChatRequest, ChatResult, LLM } from '../../src/llm/types';
import { makeRepo } from '../helpers/repo';

type Step = [string, Record<string, unknown>];
const page = (body: string) => `<!doctype html><body><script>${body}</script></body>`;
const GOOD = page('draw()');
const BAD = page('BAD(');
const write = (content: string): Step => ['write', { path: 'index.html', content }];
const finish: Step = ['finish', { summary: 'built' }];
const passes: Step = ['set_check', { cmd: 'node -e "process.exit(0)"' }];
const look: Step = ['grep', { pattern: 'draw' }];
let n = 0;

class Script implements LLM {
  sent: ChatRequest[] = [];
  constructor(private steps: Step[]) {}
  async chat(req: ChatRequest): Promise<ChatResult> {
    this.sent.push(structuredClone(req));
    const s = this.steps.shift();
    if (!s) throw new Error('script ran out');
    return { content: '', toolCalls: [{ id: `p${++n}`, name: s[0], args: s[1] }], parseFailures: 0, usage: { prompt: 0, completion: 5 } };
  }
  times = (t: string) => this.sent.at(-1)!.messages.filter((m) => m.content.includes(t)).length;
}

/** A browser in which every page that contains BAD throws. */
const load = async (file: string) => (readFileSync(file, 'utf8').includes('BAD') ? ['SyntaxError: Unexpected end of input (index.html, line 1)'] : []);

async function run(steps: Step[], extra: Partial<AgentDeps> = {}, files: Record<string, string> = { 'README.md': 'x\n' }) {
  const root = makeRepo(files);
  const dir = join(root, '.anu', 'runs', 'r1');
  const ledger = new Ledger(join(dir, 'ledger.jsonl'));
  const m = new Script([...steps]);
  const res = await runAgent(
    { root, llm: m, profile: profileFor('fake'), asker: new HeadlessAsker(), ledger, wallMs: 600_000, includeGlobal: false, window: 32768, sessionPath: join(dir, 'session.jsonl'), pageLoad: load, ...extra },
    'Build a page',
  );
  const html = () => (existsSync(join(root, 'index.html')) ? readFileSync(join(root, 'index.html'), 'utf8') : null);
  return { res, m, ledger, html };
}

describe('page-load check', () => {
  test('a passing check does not make a broken page green, and the model is told at once', async () => {
    const r = await run([passes, write(BAD), write(GOOD), finish]);
    // The last one is finish checking again: a new file's fingerprint only covers the turn that wrote it.
    expect(r.ledger.ofType('check').map((c) => c.code)).toEqual([0, 1, 0, 0]);
    expect(r.ledger.ofType('green')).toHaveLength(1);
    expect(r.m.sent[2]!.messages.at(-1)!.content).toContain('PAGE BROKEN');
    expect(r.res).toMatchObject({ verified: true, status: 'done' });
  });
  test('without a check the error still comes back with the edit', async () => {
    const r = await run([write(BAD), write(GOOD), finish]);
    expect(r.m.sent[1]!.messages.at(-1)!.content).toContain('Unexpected end of input');
    expect(r.res.status).toBe('done');
  });
  test('finish is refused while the page is broken, three times, then the run ends as failed', async () => {
    const r = await run([write(BAD), finish, finish, finish, finish]);
    expect(r.ledger.ofType('finish_refused_page')).toHaveLength(3);
    expect(r.res).toMatchObject({ verified: false, status: 'failed' });
    expect(r.res.summary).toContain('index.html is broken');
  });
  test('a page left broken goes back to the last version that opened', async () => {
    const r = await run([write(GOOD), write(BAD), finish, finish, finish, finish]);
    expect(r.html()).toBe(GOOD);
    expect(r.res.summary).toContain('was put back');
    expect(r.res.status).toBe('done');
  });
  test('but not to a skeleton of it', async () => {
    const big = page(`BAD(${'x'.repeat(4000)}`);
    const r = await run([write(GOOD), write(big), finish, finish, finish, finish]);
    expect(r.html()).toBe(big);
    expect(r.res.status).toBe('failed');
  });
  test('a broken page after a green one is put back to green', async () => {
    const r = await run([passes, write(GOOD), write(BAD), finish, finish, finish, finish, finish]);
    expect(r.html()).toBe(GOOD);
    expect(r.res.verified).toBe(true);
  });
  test('the project tests passing does not outrank a page that will not open', async () => {
    const r = await run([write(BAD), finish, finish, finish, finish, finish], { projectVerify: 'node -e "process.exit(0)"' });
    expect(r.res.verified).toBe(false);
  });
  test('errors the page had before the run are not held against it', async () => {
    const r = await run([passes, write(`${BAD}<p>new</p>`), finish], {}, { 'index.html': BAD });
    expect(r.res).toMatchObject({ verified: true });
    expect(newErrors(['E: a (x.html, line 9)', 'E: b (x.html, line 2)'], ['E: a (x.html, line 4)'])).toEqual(['E: b (x.html, line 2)']);
  });
  test('each version is opened once; no browser, a dead browser, chat, or no page never stops a run', async () => {
    let opened = 0;
    await run([passes, write(GOOD), look, finish], { pageLoad: async () => (opened++, []) });
    expect(opened).toBe(1);
    const gone = await run([write(BAD), finish], { pageLoad: async () => null });
    expect(gone.res.status).toBe('done');
    const dead = await run([write(BAD), finish], { pageLoad: async () => Promise.reject(new Error('died')) });
    expect(dead.res.status).toBe('done');
    expect(dead.ledger.ofType('page_load_skipped')[0]).toMatchObject({ reason: 'died' });
    expect((await run([write(BAD), finish], { chat: true })).ledger.ofType('page_load')).toHaveLength(0);
    expect((await run([['write', { path: 'a.py', content: 'x=1\n' }], finish])).ledger.ofType('page_load')).toHaveLength(0);
  });
  test('after a page check that found errors, a finish without an edit is sent back twice', async () => {
    const seen: LookResult = { report: '- Uncaught error: x', hard: ['Uncaught error: x'], dead: [], controls: 0, ms: 1 };
    const r = await run([write(GOOD), finish, finish, finish, finish], { look: async () => seen });
    expect(r.ledger.ofType('look_unchanged')).toHaveLength(2);
    expect(r.m.times('has not changed since the last page check')).toBe(2);
  });
  test('on unless ANU_PAGELOAD=0', () => {
    expect(pageLoadFromEnv({})).toBeFunction();
    expect(pageLoadFromEnv({ ANU_PAGELOAD: '0' })).toBeUndefined();
  });
});
