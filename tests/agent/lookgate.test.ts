import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { type AgentDeps, runAgent } from '../../src/agent/agent';
import { clipReport, lookFromEnv, pageToLookAt } from '../../src/agent/lookgate';
import { HeadlessAsker } from '../../src/ask/asker';
import type { LookResult } from '../../src/browser/look';
import { Ledger } from '../../src/ledger/ledger';
import { profileFor } from '../../src/llm/profiles';
import type { ChatRequest, ChatResult, LLM } from '../../src/llm/types';
import { makeRepo } from '../helpers/repo';

const PAGE = '<!doctype html><body><button>Go</button></body>';
let n = 0;

/** A model that plays a script of tool calls and remembers what it was sent. */
class Script implements LLM {
  sent: ChatRequest[] = [];
  private steps: Array<[string, Record<string, unknown>]>;
  constructor(steps: Array<[string, Record<string, unknown>]>) {
    this.steps = [...steps];
  }
  async chat(req: ChatRequest): Promise<ChatResult> {
    this.sent.push(structuredClone(req));
    const s = this.steps.shift();
    if (!s) throw new Error('script ran out');
    return { content: '', toolCalls: [{ id: `l${++n}`, name: s[0], args: s[1] }], parseFailures: 0, usage: { prompt: 0, completion: 5 } };
  }
  times(text: string): number {
    return this.sent.at(-1)!.messages.filter((m) => m.content.includes(text)).length;
  }
}
const write = (content: string): [string, Record<string, unknown>] => ['write', { path: 'index.html', content }];
const finish: [string, Record<string, unknown>] = ['finish', { summary: 'built' }];
const seen = (o: Partial<LookResult> = {}): LookResult => ({ report: '- button "Go": clicked: nothing visible changed', hard: [], dead: [], controls: 1, ms: 5, ...o });

function run(steps: Array<[string, Record<string, unknown>]>, looks: Array<LookResult | null | Error>, extra: Partial<AgentDeps> = {}) {
  const root = makeRepo({ 'README.md': 'x\n' });
  const dir = join(root, '.anu', 'runs', 'r1');
  const ledger = new Ledger(join(dir, 'ledger.jsonl'));
  const m = new Script(steps);
  let walks = 0;
  const deps: AgentDeps = {
    root, llm: m, profile: profileFor('fake'), asker: new HeadlessAsker(), ledger, wallMs: 600_000, includeGlobal: false, window: 32768,
    sessionPath: join(dir, 'session.jsonl'),
    look: async () => {
      const r = looks[walks++];
      if (r instanceof Error) throw r;
      return r ?? null;
    },
    ...extra,
  };
  return runAgent(deps, 'Build a page').then((res) => ({ res, m, ledger, walks }));
}

describe('page check gate', () => {
  test('the first finish is sent back with what the browser saw; a clean second look ends the run', async () => {
    const r = await run([write(PAGE), finish, write(`${PAGE}<p>ok</p>`), finish], [seen(), seen()]);
    expect(r.m.times('PAGE CHECK before finishing')).toBe(1);
    expect(r.m.times('nothing visible changed')).toBe(1);
    expect(r.walks).toBe(2);
    expect(r.res.status).toBe('done');
  });
  test('errors that remain are sent back again, three looks at most', async () => {
    const bad = seen({ hard: ['Uncaught error: x, when the page loads'] });
    const r = await run([write(PAGE), finish, write(`${PAGE}1`), finish, write(`${PAGE}2`), finish, write(`${PAGE}3`), finish], [bad, bad, bad, bad]);
    expect(r.walks).toBe(3);
    expect(r.m.times('Still wrong')).toBe(2);
    expect(r.res.status).toBe('done');
  });
  test('a button that stays dead is mentioned once more, not twice', async () => {
    const dead = seen({ dead: ['button "Go"'] });
    const r = await run([write(PAGE), finish, write(`${PAGE}1`), finish, write(`${PAGE}2`), finish], [dead, dead, dead]);
    expect(r.m.times('Still wrong')).toBe(1);
    expect(r.walks).toBe(3);
  });
  test('nothing changed since a look without errors: the finish stands', async () => {
    const r = await run([write(PAGE), finish, finish], [seen({ dead: ['button "Go"'] })]);
    expect(r.walks).toBe(1);
    expect(r.res.status).toBe('done');
  });
  test('a change to the tests alone does not call for another walk', async () => {
    const r = await run([write(PAGE), finish, ['write', { path: 'app.test.js', content: '1\n' }], finish], [seen(), seen()]);
    expect(r.walks).toBe(1);
  });
  test('comes with the spec audit in one message', async () => {
    const r = await run([write(PAGE), finish, finish], [seen()], { specAudit: true });
    expect(r.m.sent.at(-1)!.messages.filter((m) => m.content.includes('PAGE CHECK') && m.content.includes('SPEC AUDIT'))).toHaveLength(1);
  });
  test('no browser, a failed walk, no page, or no time left never stops a run', async () => {
    expect((await run([write(PAGE), finish], [null])).res.status).toBe('done');
    const failed = await run([write(PAGE), finish], [new Error('browser died')]);
    expect(failed.res.status).toBe('done');
    expect(failed.ledger.ofType('look_skipped')[0]).toMatchObject({ reason: 'browser died' });
    expect((await run([['write', { path: 'a.py', content: 'x=1\n' }], finish], [seen()])).walks).toBe(0);
    expect((await run([write(PAGE), finish], [seen()], { wallMs: 60_000 })).walks).toBe(0);
  });
  test('a run whose check keeps failing is shown its page after four failures, twice at most', async () => {
    const edits = Array.from({ length: 30 }, (_, i): [string, Record<string, unknown>] => ['edit', { path: 'index.html', old: '</button>', new: `${i}</button>` }]);
    const r = await run([write(PAGE), ['set_check', { cmd: 'node -e "process.exit(1)"' }], ...edits], Array(9).fill(seen({ hard: ['Uncaught error: x is undefined'] })), { maxTurns: 16, loop: { checks: 3, tokens: 14_000 } });
    expect(r.walks).toBe(2);
    const sentIn = (text: string) => r.m.sent.filter((q) => q.messages.some((m) => m.content.includes(text))).length;
    expect(sentIn('the check keeps failing')).toBeGreaterThan(1);
    // A fresh pass clears the conversation; what was wrong in the browser goes along in the harness's facts.
    expect(r.ledger.ofType('loop_pass').length).toBeGreaterThan(1);
    const last = r.m.sent.at(-1)!.messages.map((m) => m.content).join('\n');
    expect(last).toContain('Wrong in the real browser at the last page check');
    expect(last).toContain('x is undefined');
    expect(r.ledger.ofType('look').map((l) => l.round)).toEqual(['stuck', 'stuck']);
    expect(r.res.status).toBe('failed');
  }, 30_000);
  const passes: [string, Record<string, unknown>] = ['set_check', { cmd: 'node -e "process.exit(0)"' }];
  const bad = seen({ hard: ['Uncaught error: walls, when the page loads'] });
  test('a passing check does not make a page with an uncaught error verified', async () => {
    const r = await run([write(PAGE), passes, finish, finish, finish, finish], [bad]);
    expect(r.res).toMatchObject({ verified: false, status: 'failed' });
    expect(r.res.summary).toContain('walls');
  });
  test('a page changed after the last look is looked at once more for the verdict, and only then', async () => {
    const steps = [write(PAGE), passes, finish, write(`${PAGE}1`), finish, write(`${PAGE}2`), finish, write(`${PAGE}3`), finish];
    const fixed = await run(steps, [bad, bad, bad, seen()]);
    expect(fixed.walks).toBe(4);
    expect(fixed.res).toMatchObject({ verified: true, status: 'done' });
    expect(fixed.res.summary).not.toContain('walls');
    expect((await run(steps, [bad, bad, bad, bad])).res.verified).toBe(false);
    expect((await run([write(PAGE), passes, finish, finish], [seen()])).walks).toBe(1);
  }, 20_000);
  test('a dead button is named in the summary but does not fail the run', async () => {
    const r = await run([write(PAGE), passes, finish, finish], [seen({ dead: ['button "Go"'] })]);
    expect(r.res).toMatchObject({ verified: true, status: 'done' });
    expect(r.res.summary).toContain('button "Go"');
  });
  test('off unless ANU_LOOK=1', () => {
    expect(lookFromEnv({})).toBeUndefined();
    expect(lookFromEnv({ ANU_LOOK: '0' })).toBeUndefined();
    expect(lookFromEnv({ ANU_LOOK: '1' })).toBeFunction();
  });
});

describe('which page', () => {
  const pick = (files: Record<string, string>, changed = Object.keys(files)) => pageToLookAt(makeRepo(files), changed);
  test('index.html over others, shallow over deep, never a test page', () => {
    expect(pick({ 'about.html': PAGE, 'index.html': PAGE, 'sub/index.html': PAGE })).toBe('index.html');
    expect(pick({ 'tests/index.html': PAGE, 'app.test.html': PAGE, 'game.html': PAGE })).toBe('game.html');
  });
  test('a changed script leads to the page that loads it', () => {
    expect(pick({ 'index.html': '<body><script src="js/app.js"></script>', 'js/app.js': '1' }, ['js/app.js'])).toBe('index.html');
    expect(pick({ 'index.html': PAGE, 'other.js': '1' }, ['other.js'])).toBeNull();
  });
  test('templates and pages that need a server are left alone', () => {
    expect(pick({ 'index.html': '<body>{% block x %}' })).toBeNull();
    expect(pick({ 'index.html': '<body><script type="module" src="/src/main.tsx"></script>' })).toBeNull();
    expect(pick({ 'index.html': '<body><script type="module" src="./a.js"></script>', 'a.js': '' })).toBeNull();
    expect(pick({ 'index.html': '<body><script src="https://cdn.example/x.js"></script>' })).toBe('index.html');
  });
  test('a long report is cut to whole lines', () => {
    const c = clipReport(Array.from({ length: 40 }, () => 'y'.repeat(900)).join('\n'));
    expect(c.length).toBeLessThan(5_500);
    expect(c).toMatch(/more lines left out/);
  });
});
