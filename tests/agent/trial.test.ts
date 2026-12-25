import { describe, expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AgentDeps, resumeAgent, runAgent } from '../../src/agent/agent';
import { namesIn, tidyFromEnv } from '../../src/agent/trial';
import { HeadlessAsker } from '../../src/ask/asker';
import { git } from '../../src/git/git';
import { Ledger } from '../../src/ledger/ledger';
import { profileFor } from '../../src/llm/profiles';
import type { ChatRequest, ChatResult, LLM, ToolCall } from '../../src/llm/types';
import { fixtureFiles, makeRepo } from '../helpers/repo';

type Call = [string, Record<string, unknown>];
let n = 0;
class Model implements LLM {
  requests: ChatRequest[] = [];
  constructor(private script: Call[][]) {}
  async chat(req: ChatRequest): Promise<ChatResult> {
    this.requests.push(structuredClone(req));
    const cs = this.script.shift();
    if (!cs) throw new Error(`script ran out at request ${this.requests.length}`);
    return {
      content: '',
      parseFailures: 0,
      usage: { prompt: 0, completion: 5 },
      toolCalls: cs.map(([name, args]): ToolCall => ({ id: `t${++n}`, name, args })),
    };
  }
  saw = (s: string) => this.requests.some((r) => r.messages.some((m) => m.content.includes(s)));
}

const FIX: Call = ['edit', { path: 'math.js', old: 'return a - b;', new: 'return a + b;' }];
const DONE: Call = ['finish', { summary: 'fixed add' }];
const script = (path: string): Call => ['write', { path, content: "import { add } from './math.js';\nprocess.exit(add(1, 2) === 3 ? 0 : 1);\n" }];
const check = (cmd: string): Call => ['set_check', { cmd }];

function setup() {
  const root = makeRepo(fixtureFiles('js-add'));
  const dir = join(root, '.anu', 'runs', 'r1');
  const ledger = new Ledger(join(dir, 'ledger.jsonl'));
  const deps = (llm: LLM, more: Partial<AgentDeps> = {}): AgentDeps => ({
    root,
    llm,
    profile: profileFor('fake-model'),
    asker: new HeadlessAsker(),
    ledger,
    wallMs: 120_000,
    includeGlobal: false,
    window: 32768,
    sessionPath: join(dir, 'session.jsonl'),
    tidy: true,
    ...more,
  });
  return { root, dir, ledger, deps, has: (f: string) => existsSync(join(root, f)), moved: (f: string) => existsSync(join(dir, 'trial-files', f)) };
}

describe('trial files', () => {
  test('a repro script is moved out at the end, after the check that uses it, with no extra turn', async () => {
    const s = setup();
    const m = new Model([[script('repro_task.mjs'), check('node repro_task.mjs')], [FIX], [DONE]]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true, changed: ['math.js'] });
    expect(s.has('repro_task.mjs')).toBe(false);
    expect(s.moved('repro_task.mjs')).toBe(true);
    expect(res.summary).toContain('repro_task.mjs');
    expect(s.ledger.ofType('trial_files')).toHaveLength(1);
  });

  test('a model that deletes its own check script does not get it put back in the project', async () => {
    const s = setup();
    const m = new Model([[script('repro_task.mjs'), check('node repro_task.mjs')], [FIX], [['bash', { cmd: 'rm repro_task.mjs' }]], [DONE], [DONE]]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true, changed: ['math.js'] });
    expect(s.has('repro_task.mjs')).toBe(false);
  });

  test('a scratch folder goes with its files; a staged one leaves the index too', async () => {
    const s = setup();
    const m = new Model([[['write', { path: 'scratch/try.mjs', content: 'process.exit(0);\n' }], FIX], [['bash', { cmd: 'git add -A' }]], [DONE]]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res.changed).toEqual(['math.js']);
    expect(s.has('scratch')).toBe(false);
    expect(git(s.root, ['ls-files', 'scratch']).out).toBe('');
  });

  test('a script with an ordinary name is asked about once, then moved', async () => {
    const s = setup();
    const m = new Model([[script('proto.mjs'), check('node proto.mjs')], [FIX], [DONE], [DONE]]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.saw('proto.mjs looks like a trial file')).toBe(true);
    expect(res).toMatchObject({ verified: true, changed: ['math.js'] });
    expect(s.moved('proto.mjs')).toBe(true);
  });

  test('saved command output goes too, but not a requirements file or notes the model wrote', async () => {
    const s = setup();
    const m = new Model([
      [['bash', { cmd: 'echo hi > spec_out.txt; echo x > requirements.txt' }], ['write', { path: 'notes.txt', content: 'n\n' }]],
      [['bash', { cmd: 'cat notes.txt' }], FIX],
      [DONE],
      [DONE],
    ]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.saw('spec_out.txt looks like a trial file')).toBe(true);
    expect(res.changed).toEqual(['math.js', 'notes.txt', 'requirements.txt']);
    expect(s.moved('spec_out.txt')).toBe(true);
  });

  test('keep leaves a script in the project', async () => {
    const s = setup();
    const m = new Model([[script('proto.mjs'), check('node proto.mjs')], [FIX], [DONE], [['finish', { summary: 'KEEP: `./proto.mjs`. Fixed add.' }]]]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res.changed).toEqual(['math.js', 'proto.mjs']);
  });

  test('a run that hits its limit moves only the obvious ones', async () => {
    const s = setup();
    const m = new Model([[script('proto.mjs'), script('repro.mjs')], [check('node proto.mjs')], [FIX]]);
    await runAgent(s.deps(m, { maxTurns: 3 }), 'Fix add in math.js');
    expect(s.has('proto.mjs')).toBe(true);
    expect(s.has('repro.mjs')).toBe(false);
  });

  test('stays: a file the request names, one the change uses, a real test, a new module nobody ran', async () => {
    const s = setup();
    const m = new Model([
      [script('repro_a.mjs'), ['write', { path: 'tmp-dir.js', content: 'export const d = 1;\n' }], ['write', { path: 'tests/repro_1.test.js', content: '\n' }], ['write', { path: 'util.js', content: 'export const u = 1;\n' }]],
      [['edit', { path: 'math.js', old: 'return a - b;', new: "return a + b; // see './tmp-dir.js'" }]],
      [DONE],
    ]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js and leave a script repro_a.mjs');
    expect(res.changed).toEqual(['math.js', 'repro_a.mjs', 'tests/repro_1.test.js', 'tmp-dir.js', 'util.js']);
  });

  test("stays: the user's own untracked file, even when the model rewrites it", async () => {
    const s = setup();
    writeFileSync(join(s.root, 'scratch.mjs'), 'mine\n');
    const m = new Model([[['bash', { cmd: 'cat scratch.mjs' }], script('scratch.mjs')], [FIX], [DONE]]);
    await runAgent(s.deps(m), 'Fix add in math.js');
    expect(s.has('scratch.mjs')).toBe(true);
  });

  test('stays: everything, when the run only made new files, in chat, or when switched off', async () => {
    const only = setup();
    await runAgent(only.deps(new Model([[script('repro.mjs')], [DONE]])), 'Build a thing');
    expect(only.has('repro.mjs')).toBe(true);
    for (const more of [{ chat: true }, { tidy: undefined }]) {
      const s = setup();
      await runAgent(s.deps(new Model([[script('repro.mjs')], [FIX], [DONE]]), more), 'Fix add in math.js');
      expect(s.has('repro.mjs')).toBe(true);
    }
  });

  test('a request for a script is asked about, even with an obvious name', async () => {
    const s = setup();
    const m = new Model([[script('repro.mjs')], [FIX], [DONE], [['finish', { summary: 'Fixed add.\nKEEP: repro.mjs' }]]]);
    await runAgent(s.deps(m), 'Fix add in math.js, and write a repro script for it');
    expect(m.saw('repro.mjs looks like a trial file')).toBe(true);
    expect(s.has('repro.mjs')).toBe(true);
  });

  test('a resumed session does not bring a moved file back or run its check', async () => {
    const s = setup();
    await runAgent(s.deps(new Model([[script('repro.mjs'), check('node repro.mjs')], [FIX], [DONE]])), 'Fix add in math.js');
    const res = await resumeAgent(s.deps(new Model([[DONE]])));
    expect(res).toMatchObject({ status: 'done', changed: ['math.js'] });
    expect(s.has('repro.mjs')).toBe(false);
  });

  test('namesIn and the switch', () => {
    expect(namesIn('cd x && node ./check_task.cjs | head -5')).toEqual(['check_task.cjs']);
    expect(tidyFromEnv({})).toBe(true);
    expect(tidyFromEnv({ ANU_TIDY: '0' })).toBe(false);
  });
});
