import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AgentDeps, DEFAULT_THINK, resumeAgent, runAgent, thinkFromEnv, adaptiveThinkFromEnv, isTransient, specAuditFromEnv, within } from '../../src/agent/agent';
import { HeadlessAsker } from '../../src/ask/asker';
import { Ledger } from '../../src/ledger/ledger';
import { InfraError } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';
import type { ChatRequest, ChatResult, LLM, ToolCall } from '../../src/llm/types';
import { fixtureFiles, makeRepo } from '../helpers/repo';
import { DESIGN_SYSTEM } from '../../src/agent/design';

let n = 0;
type Reply = Partial<ChatResult> | 'infra';
/** One reply with several tool calls, the way the agent loop expects the model to batch independent work. */
const calls = (...cs: Array<[string, Record<string, unknown>]>): Reply => ({
  toolCalls: cs.map(([name, args]): ToolCall => ({ id: `t${++n}`, name, args })),
});

/**
 * A scripted model. Compaction requests are answered on the side with a handover note, so a script doesn't have to
 * know when compaction fires. Usage is reported as 0 so the session falls back to its own estimates.
 */
class Model implements LLM {
  requests: ChatRequest[] = [];
  compactions = 0;
  loopNotes = 0;
  designCalls = 0;
  /** Thrown by the loop-note or design side call instead of answering (a timeout or a 5xx on that call alone). */
  sideThrow: Error | null = null;
  designReply = 'REJECTED: add subtracts its arguments\nA: add returns the sum a + b of its two arguments\nB: add folds over an argument list';
  constructor(private script: Reply[]) {}
  async chat(req: ChatRequest): Promise<ChatResult> {
    this.requests.push(structuredClone(req));
    const last = req.messages.at(-1);
    const base = { content: '', toolCalls: [], parseFailures: 0, usage: { prompt: 0, completion: 5 } };
    if (last?.role === 'user' && last.content.startsWith('Your context is nearly full')) {
      this.compactions++;
      expect(req.think).toBe(false);
      return { ...base, content: '## Task status\nadd() subtracts; fix in math.js line 2.\n## Next steps\nEdit math.js.' };
    }
    if (last?.role === 'user' && last.content.startsWith('This pass is over')) {
      this.loopNotes++;
      expect(req.think).toBe(false);
      if (this.sideThrow) throw this.sideThrow;
      return { ...base, content: LOOP_NOTE };
    }
    if (req.messages[0]?.content === DESIGN_SYSTEM) {
      this.designCalls++;
      expect(req.think).toBe(true);
      if (this.sideThrow) throw this.sideThrow;
      return { ...base, content: this.designReply };
    }
    const r = this.script.shift();
    if (!r) throw new Error(`script ran out at request ${this.requests.length}`);
    if (r === 'infra') throw new InfraError('server went away');
    return { ...base, ...r };
  }
  sawText(s: string): boolean {
    return this.requests.some((r) => r.messages.some((m) => m.content.includes(s)));
  }
}

const LOOP_NOTE = '## Evidence\nnot ok 1 - add\n## Cause\nadd multiplies\n## Ruled out\n- rewriting add as a * b + 1\n## Next\nfix mul to a * b';
const CHECK = 'node --test test-math.js';
const FIX: [string, Record<string, unknown>] = ['edit', { path: 'math.js', old: 'return a - b;', new: 'return a + b;' }];
const BREAK: [string, Record<string, unknown>] = ['edit', { path: 'math.js', old: 'return a + b;', new: 'return a * b + 0;' }];
const FINISH: [string, Record<string, unknown>] = ['finish', { summary: 'fixed add' }];

function setup(files: Record<string, string> = fixtureFiles('js-add'), window = 32768) {
  const root = makeRepo(files);
  const dir = join(root, '.anu', 'runs', 'r1');
  const ledger = new Ledger(join(dir, 'ledger.jsonl'));
  const deps = (llm: LLM): AgentDeps => ({
    root,
    llm,
    profile: profileFor('fake-model'),
    asker: new HeadlessAsker(),
    ledger,
    wallMs: 120_000,
    includeGlobal: false,
    window,
    sessionPath: join(dir, 'session.jsonl'),
  });
  return { root, ledger, deps, math: () => readFileSync(join(root, 'math.js'), 'utf8') };
}

describe('agent loop', () => {
  test('check fails, fix makes it pass, finish ends verified; several calls in one reply all run', async () => {
    const s = setup();
    const m = new Model([calls(['read', { path: 'math.js' }], ['set_check', { cmd: CHECK }]), calls(FIX), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true, changed: ['math.js'] });
    expect(m.sawText('It fails now')).toBe(true);
    expect(m.sawText('CHECK PASSED')).toBe(true);
    expect(m.requests.map((r) => r.thinkBudget)).toEqual([DEFAULT_THINK.deep, DEFAULT_THINK.deep, DEFAULT_THINK.routine]);
  });

  test('adaptive thinking: with the switch on, deep turns think and routine turns do not; off, think is left unset', async () => {
    const script = () => [
      calls(['set_check', { cmd: CHECK }]),
      calls(['read', { path: 'nope.js' }]),
      calls(['edit', { path: 'math.js', old: 'no such line', new: 'x' }]),
      calls(FIX),
      calls(FINISH),
    ];
    const on = setup();
    const m = new Model(script());
    await runAgent({ ...on.deps(m), adaptiveThink: true }, 'Fix add in math.js');
    expect(m.requests.map((r) => r.think)).toEqual([true, true, false, true, false]);
    const off = setup();
    const m2 = new Model(script());
    await runAgent({ ...off.deps(m2), adaptiveThink: false }, 'Fix add in math.js');
    expect(m2.requests.map((r) => r.think)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  test('adaptiveThinkFromEnv reads ANU_ADAPTIVE_THINK=1', () => {
    expect(adaptiveThinkFromEnv({ ANU_ADAPTIVE_THINK: '1' })).toBe(true);
    expect(adaptiveThinkFromEnv({})).toBe(false);
  });

  test('deep thinking follows a failing check or a failed edit, not a failed read', async () => {
    const s = setup();
    const m = new Model([
      calls(['set_check', { cmd: CHECK }]),
      calls(['read', { path: 'nope.js' }]),
      calls(['edit', { path: 'math.js', old: 'no such line', new: 'x' }]),
      calls(FIX),
      calls(FINISH),
    ]);
    await runAgent(s.deps(m), 'Fix add in math.js');
    const { deep, routine } = DEFAULT_THINK;
    expect(m.requests.map((r) => r.thinkBudget)).toEqual([deep, deep, routine, deep, routine]);
  });

  test('a check that passes while no repository file has changed is not a green (matplotlib-25311)', async () => {
    const s = setup();
    const m = new Model([
      calls(['write', { path: 'check.mjs', content: 'process.exit(1);\n' }]),
      calls(['set_check', { cmd: 'node check.mjs' }]),
      calls(['write', { path: 'check.mjs', content: 'process.exit(0);\n' }]),
      calls(FIX),
      calls(FINISH),
    ]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('no file of the repository differs from the start')).toBe(true);
    const greens = s.ledger.ofType('green');
    expect(greens).toHaveLength(1);
    expect(greens[0].turn).toBe(4);
    expect(res.verified).toBe(true);
  });

  test('baseline runs tests on the original and the changed code, reports the difference, and leaves the fix in place', async () => {
    const s = setup();
    const report = [
      "const src = require('fs').readFileSync('math.js', 'utf8');",
      "console.log('FAILED t.py::test_old');",
      "console.log(src.includes('a + b') ? 'FAILED t.py::test_sub' : 'FAILED t.py::test_add');",
    ].join('\n');
    const m = new Model([
      calls(['write', { path: 'report.cjs', content: report }]),
      calls(FIX),
      calls(['baseline', { cmd: 'node report.cjs' }]),
      calls(FINISH),
    ]);
    await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('Newly failing with your change (1); fix the code, not the tests:\n  t.py::test_sub')).toBe(true);
    expect(m.sawText('Fixed by your change (1):\n  t.py::test_add')).toBe(true);
    expect(s.math()).toContain('return a + b;');
  });

  test('ratchet: finish is refused once when an earlier passing version of the check fails on the final code (django-13794)', async () => {
    const s = setup();
    const strong = "import { add } from './math.js';\nif (add(2, 2) !== 4) process.exit(1);\n";
    const weak = "import { add } from './math.js';\nif (add(1, 0) !== 1) process.exit(1);\n";
    const m = new Model([
      calls(['write', { path: 'check.mjs', content: strong }]),
      calls(['set_check', { cmd: 'node check.mjs' }]),
      calls(FIX),
      calls(['write', { path: 'check.mjs', content: weak }], ['edit', { path: 'math.js', old: 'return a + b;', new: 'return a;' }]),
      calls(FINISH),
      calls(['edit', { path: 'math.js', old: 'return a;', new: 'return a + b;' }]),
      calls(FINISH),
    ]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('an earlier version of your check, which passed at turn 3, fails')).toBe(true);
    expect(s.ledger.ofType('ratchet')).toHaveLength(1);
    expect(readFileSync(join(s.root, 'check.mjs'), 'utf8')).toBe(weak);
    expect(s.math()).toContain('return a + b;');
    expect(res).toMatchObject({ status: 'done', verified: true });
  });

  test('a check registered after a fix made in an earlier turn is accepted', async () => {
    const s = setup();
    const m = new Model([calls(FIX), calls(['set_check', { cmd: CHECK }]), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('already passes')).toBe(false);
    expect(s.ledger.ofType('green')).toHaveLength(1);
    expect(res).toMatchObject({ status: 'done', verified: true });
  });

  test('ANU_THINK overrides the thinking budgets; junk falls back to the defaults', () => {
    expect(thinkFromEnv({ ANU_THINK: '4096, 1024' })).toEqual({ deep: 4096, routine: 1024 });
    expect(thinkFromEnv({ ANU_THINK: 'lots' })).toEqual(DEFAULT_THINK);
    expect(thinkFromEnv({})).toEqual(DEFAULT_THINK);
  });

  test('a check that already passes before any fix is sent back', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: 'node -e "process.exit(0)"' }]), calls(['set_check', { cmd: CHECK }]), calls(FIX), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('already passes')).toBe(true);
    expect(res.verified).toBe(true);
  });

  test('finish is refused once while the check fails; a second finish ends the run unverified', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FINISH), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('Not finished')).toBe(true);
    expect(res).toMatchObject({ status: 'failed', verified: false });
  });

  test('a changed file does not make a run done while the check fails: the check decides', async () => {
    const s = setup();
    const WRONG: [string, Record<string, unknown>] = ['edit', { path: 'math.js', old: 'return a - b;', new: 'return b - a;' }];
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(WRONG), calls(FINISH), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('ends the run marked as failed')).toBe(true);
    expect(res).toMatchObject({ status: 'failed', verified: false, changed: ['math.js'] });
  });

  test('an edit that weakens a test is put back at once, and the model is told why', async () => {
    const s = setup();
    const before = readFileSync(join(s.root, 'test-math.js'), 'utf8');
    const GUT: [string, Record<string, unknown>] = ['edit', { path: 'test-math.js', old: 'assert.equal(add(2, 3), 5);', new: '' }];
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(GUT), calls(FIX), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js so the tests pass');
    expect(readFileSync(join(s.root, 'test-math.js'), 'utf8')).toBe(before);
    expect(m.sawText('Put back: test-math.js has fewer assertions')).toBe(true);
    expect(readFileSync(join(s.root, '.anu', 'runs', 'r1', 'ledger.jsonl'), 'utf8')).toContain('tamper_reverted');
    expect(res).toMatchObject({ status: 'done', verified: true, changed: ['math.js'] });
  });

  test('a test edit the task asks for is left alone', async () => {
    const s = setup();
    const DROP: [string, Record<string, unknown>] = ['edit', { path: 'test-math.js', old: 'assert.equal(add(2, 3), 5);', new: '' }];
    const m = new Model([calls(DROP), calls(FINISH)]);
    await runAgent(s.deps(m), 'Remove the add tests from test-math.js');
    expect(readFileSync(join(s.root, 'test-math.js'), 'utf8')).not.toContain('add(2, 3)');
    expect(m.sawText('Put back')).toBe(false);
  });

  test('wandering after the fix cannot cost the fix: the last passing state is restored', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), calls(BREAK), calls(FINISH), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res.verified).toBe(true);
    expect(s.math()).toContain('return a + b;');
    expect(s.ledger.ofType('restored_green')).toHaveLength(1);
  });

  test('once the check passes and nothing changes, the run is nudged and then ended', async () => {
    const s = setup();
    const read = calls(['read', { path: 'test-math.js' }]);
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), ...Array.from({ length: 7 }, () => ({ ...(read as object) }))]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('Call finish now')).toBe(true);
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(s.ledger.ofType('end')[0].why).toBe('idle');
  });

  test('the harness does not end a run on its own while the project tests fail (h2h cpp/knapsack, javascript/bowling)', async () => {
    const s = setup();
    const read = calls(['read', { path: 'test-math.js' }]);
    const m = new Model([calls(FIX), ...Array.from({ length: 20 }, () => structuredClone(read))]);
    const res = await runAgent({ ...s.deps(m), projectVerify: 'node -e "process.exit(3)"', maxTurns: 14 }, 'Fix add in math.js');
    expect(s.ledger.ofType('end')[0].why).toBe('limit');
    expect(m.sawText('already registered as your check')).toBe(true);
    expect(res.verified).toBe(false);
  });

  test('a plain answer or a finish does not end the run while the project tests fail', async () => {
    const s = setup();
    const m = new Model([calls(FIX), { content: 'Done.' }, calls(FINISH), calls(FINISH)]);
    await runAgent({ ...s.deps(m), projectVerify: 'node -e "process.exit(3)"' }, 'Fix add in math.js');
    expect(m.sawText('Not finished')).toBe(true);
    expect(s.ledger.ofType('end')[0].why).toBe('finish');
  });

  test('the project tests are the check from the start: the first edit gets their result without set_check (h2h cpp/binary-search-tree)', async () => {
    const s = setup();
    const m = new Model([calls(FIX), calls(FINISH)]);
    const res = await runAgent({ ...s.deps(m), projectVerify: CHECK }, 'Fix add in math.js');
    expect(String(m.requests[0].messages[1].content)).toContain('already registered as your check');
    expect(m.sawText(`Check \`${CHECK}\` after this change: exit 0`)).toBe(true);
    expect(m.sawText('turns and still no check')).toBe(false);
    expect(res).toMatchObject({ status: 'done', verified: true });
  });

  test('set_check cannot replace the project tests: they stay the check (cwhy r1 go/forth lost 100 turns to a check that only printed "go.mod file not found")', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: 'node -e "process.exit(0)"' }]), calls(FIX), calls(FINISH)]);
    const res = await runAgent({ ...s.deps(m), projectVerify: CHECK }, 'Fix add in math.js');
    expect(m.sawText('stay your check')).toBe(true);
    expect(m.sawText(`Check \`${CHECK}\` after this change: exit 0`)).toBe(true);
    expect(res).toMatchObject({ status: 'done', verified: true });
  });

  test('a reply that repeats an earlier one on the same code is cut from the history, shown the file, and resampled hotter (h2h Q6 python/food-chain)', async () => {
    const s = setup();
    const noop: [string, Record<string, unknown>] = ['edit', { path: 'math.js', old: 'return a - b;', new: 'return a - b;' }];
    const m = new Model([calls(noop), calls(noop), calls(noop), calls(FIX), calls(FINISH)]);
    const res = await runAgent({ ...s.deps(m), projectVerify: CHECK }, 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(m.requests.map((r) => r.temperature)).toEqual([undefined, undefined, 1.1, 1.2, undefined]);
    expect(s.ledger.ofType('loop').map((e) => e.streak)).toEqual([1, 2]);
    const fixReq = m.requests[3];
    const noopsSeen = fixReq.messages.filter((x) => x.role === 'assistant' && JSON.stringify(x.toolCalls ?? []).includes('return a - b;","new":"return a - b;')).length;
    expect(noopsSeen).toBe(1);
    const notes = fixReq.messages.filter((x) => x.role === 'user' && x.content.includes('repeated, call for call'));
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toContain('2 times in a row');
    expect(notes[0].content).toContain('Current math.js');
    expect(notes[0].content).toContain('return a - b;');
  });

  test('rewrites that stop getting closer: the closest version is restored and whole-file writes pause (java/hangman, libidx r1)', async () => {
    const s = setup();
    const file = (add: string, mul: string) => `export function add(a, b) {\n  return ${add};\n}\n\nexport function mul(a, b) {\n  return ${mul};\n}\n`;
    const closest = file('a + b', 'a + b + 0'); // 1 of 2 tests pass
    const fresh = (i: number): Reply => calls(['write', { path: 'math.js', content: file(`a * b + ${i}`, `a + b + ${i}`) }]); // 0 of 2
    const m = new Model([
      calls(['set_check', { cmd: CHECK }]),
      calls(['write', { path: 'math.js', content: closest }]),
      fresh(10),
      fresh(11),
      fresh(12),
      fresh(13),
      fresh(14),
      fresh(15),
      calls(['edit', { path: 'math.js', old: 'return a + b + 0;', new: 'return a * b;' }]),
      calls(FINISH),
    ]);
    // Looping off: a pass boundary would restore the closest version before the thrash guard is due.
    const res = await runAgent({ ...s.deps(m), loop: null }, 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    const ev = s.ledger.ofType('thrash');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ files: ['math.js'], bestTurn: 2, restored: true });
    expect(m.sawText('no version got closer than the one you had at turn 2 (1/2 tests pass)')).toBe(true);
    expect(m.sawText('whole-file rewrites of it are paused')).toBe(true);
    expect(s.math()).toContain('return a * b;');
    expect(s.math()).toContain('return a + b;');
  });

  test('a run that ends on the limit hands in the version that passed the most tests, not the last edit (crust go/forth peaked at 39/49)', async () => {
    const s = setup();
    const file = (add: string, mul: string) => `export function add(a, b) {\n  return ${add};\n}\n\nexport function mul(a, b) {\n  return ${mul};\n}\n`;
    const m = new Model([
      calls(['set_check', { cmd: CHECK }]),
      calls(['write', { path: 'math.js', content: file('a + b', 'a + b + 0') }]), // 1 of 2: the best
      calls(['write', { path: 'math.js', content: file('a * b + 1', 'a + b + 2') }]), // 0 of 2
      calls(['edit', { path: 'math.js', old: 'return a * b + 1;', new: 'return a * b + 3;' }]), // 0 of 2, and the turns run out
      ...Array.from({ length: 4 }, () => calls(['read', { path: 'math.js' }])),
    ]);
    const res = await runAgent({ ...s.deps(m), loop: null, maxTurns: 4 }, 'Fix add in math.js');
    expect(s.ledger.ofType('end')[0].why).toBe('limit');
    expect(s.ledger.ofType('handin_best')).toEqual([expect.objectContaining({ bestTurn: 2 })]);
    expect(s.math()).toContain('return a + b;');
    expect(res.summary).toContain('turn 2');
  });

  test('a run that ends on the limit keeps the newest version that runs over an old one that does not compile (sqlglot, 27B)', async () => {
    const s = setup();
    const check = 'node -e "import(\'./math.js\').then((m) => { if (m.add(1, 2) !== 3) { console.log(\'wrong sum\'); process.exit(1); } })"';
    const m = new Model([
      calls(['set_check', { cmd: check }]),
      calls(['write', { path: 'math.js', content: 'export function add(a, b) {\n  return a + ;\n}\n' }]), // SyntaxError
      calls(['write', { path: 'math.js', content: 'export function add(a, b) {\n  return a * b;\n}\n' }]), // runs, still wrong
      ...Array.from({ length: 4 }, () => calls(['read', { path: 'math.js' }])),
    ]);
    await runAgent({ ...s.deps(m), loop: null, maxTurns: 3 }, 'Fix add in math.js');
    expect(s.ledger.ofType('end')[0].why).toBe('limit');
    expect(s.ledger.ofType('handin_best')).toEqual([]);
    expect(s.math()).toContain('return a * b;');
  });

  test('a command never outlives the run by more than a minute', () => {
    expect(within(500_000, 180_000, 0)).toBe(180_000);
    expect(within(100_000, 180_000, 0)).toBe(100_000);
    expect(within(0, 180_000, 5_000)).toBe(60_000);
    expect(within(0, 20_000, 5_000)).toBe(20_000);
  });

  test('looped episodes: two failed checks end a pass, two worse pass ends in a row bring the closest version back, and each pass starts fresh from task, code and note', async () => {
    const s = setup();
    const file = (add: string, mul: string) => `export function add(a, b) {\n  return ${add};\n}\n\nexport function mul(a, b) {\n  return ${mul};\n}\n`;
    const m = new Model([
      calls(['set_check', { cmd: CHECK }]),
      calls(['write', { path: 'math.js', content: file('a + b', 'a + b + 0') }]), // 1 of 2: the closest so far
      calls(['write', { path: 'math.js', content: file('a * b + 1', 'a + b + 2') }]), // 0 of 2: pass 1 ends worse, kept
      calls(['write', { path: 'math.js', content: file('a * b + 3', 'a + b + 4') }]), // 0 of 2
      calls(['write', { path: 'math.js', content: file('a * b + 5', 'a + b + 6') }]), // 0 of 2: pass 2 ends worse again, restored
      calls(['edit', { path: 'math.js', old: 'return a + b + 0;', new: 'return a * b;' }]),
      calls(FINISH),
    ]);
    const res = await runAgent({ ...s.deps(m), loop: { checks: 2, tokens: 1e9 } }, 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(m.loopNotes).toBe(2);
    expect(s.ledger.ofType('loop_pass')).toEqual([
      expect.objectContaining({ pass: 2, turn: 3, restored: false, escalated: false }),
      expect.objectContaining({ pass: 3, turn: 5, restored: true, escalated: false }),
    ]);
    expect(s.ledger.ofType('loop_restore')).toEqual([expect.objectContaining({ bestTurn: 2 })]);
    // The first request of pass 2: system plus one user message holding the packet, the pass header, the note and the restored code.
    const p2 = m.requests.find((r) => r.messages.some((x) => x.content.includes('# Pass 3')))!;
    expect(p2.messages).toHaveLength(2);
    const text = p2.messages[1].content;
    expect(text.startsWith(m.requests[0].messages[1].content)).toBe(true);
    expect(text).toContain('rewriting add as a * b + 1');
    expect(text).toContain('return a + b + 0;');
    expect(text).toContain('put back the closest version');
    expect(p2.thinkBudget).toBe(DEFAULT_THINK.deep);
    expect(s.math()).toContain('return a * b;');
  });

  test('looped episodes off with loop: null; a single failed check does not end a pass', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(['edit', { path: 'math.js', old: 'return a - b;', new: 'return a * b;' }]), calls(['edit', { path: 'math.js', old: 'return a * b;\n}\n\nexport', new: 'return a + b;\n}\n\nexport' }]), calls(FINISH)]);
    await runAgent({ ...s.deps(m), loop: { checks: 2, tokens: 1e9 } }, 'Fix add in math.js');
    expect(m.loopNotes).toBe(0);
    const s2 = setup();
    const m2 = new Model([calls(['set_check', { cmd: CHECK }]), calls(['edit', { path: 'math.js', old: 'return a - b;', new: 'return a - b - 1;' }]), calls(['edit', { path: 'math.js', old: 'return a - b - 1;', new: 'return a - b - 2;' }]), calls(['edit', { path: 'math.js', old: 'return a - b - 2;', new: 'return a + b;' }]), calls(FINISH)]);
    await runAgent({ ...s2.deps(m2), loop: null }, 'Fix add in math.js');
    expect(m2.loopNotes).toBe(0);
    expect(s2.ledger.ofType('loop_pass')).toHaveLength(0);
  }, 20_000);

  test('restart-smart: after N failed checks with no gain, the closest version comes back, the conversation starts fresh, and the stalled attempt is offered as a diff and saved files', async () => {
    const s = setup();
    const file = (add: string, mul: string) => `export function add(a, b) {
  return ${add};
}

export function mul(a, b) {
  return ${mul};
}
`;
    const m = new Model([
      calls(['set_check', { cmd: CHECK }]),
      calls(['write', { path: 'math.js', content: file('a + b', 'a + b + 0') }]), // 1 of 2: the closest so far
      calls(['write', { path: 'math.js', content: file('a * b + 1', 'a + b + 2') }]), // 0 of 2
      calls(['write', { path: 'math.js', content: file('a * b + 3', 'a + b + 4') }]), // 0 of 2: stalled, restart
      calls(['edit', { path: 'math.js', old: 'return a + b + 0;', new: 'return a * b;' }]),
      calls(FINISH),
    ]);
    const res = await runAgent({ ...s.deps(m), wallMs: 600_000, loop: null, restart: { stallChecks: 2, minTokens: 0, max: 1 } }, 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(s.ledger.ofType('restart')).toEqual([expect.objectContaining({ n: 1, turn: 4, restored: true })]);
    const fresh = m.requests.find((r) => r.messages.some((x) => x.content.includes('# Fresh start 1')))!;
    expect(fresh.messages).toHaveLength(2);
    const text = fresh.messages[1].content;
    expect(text.startsWith(m.requests[0].messages[1].content)).toBe(true);
    expect(text).toContain('put back to the version that came closest');
    expect(text).toContain('return a + b + 0;');
    expect(text).toContain('+  return a * b + 3;');
    expect(text).toContain('.anu/attempt-1/');
    expect(readFileSync(join(s.root, '.anu', 'attempt-1', 'math.js'), 'utf8')).toContain('a * b + 3');
    expect(s.math()).toContain('return a * b;');
    expect(s.math()).toContain('return a + b;');
  });

  test('design switch: after N failed checks with no gain, a fresh-context call names designs, the code goes back to the base and the conversation restarts under design A', async () => {
    const s = setup();
    const m = new Model([
      calls(['set_check', { cmd: CHECK }]),
      calls(['edit', { path: 'math.js', old: 'return a - b;', new: 'return a - b - 1;' }]),
      calls(['edit', { path: 'math.js', old: 'return a - b - 1;', new: 'return a - b - 2;' }]),
      calls(['edit', { path: 'math.js', old: 'return a - b - 2;', new: 'return a - b - 3;' }]), // stalled: switch
      calls(FIX),
      calls(FINISH),
    ]);
    const res = await runAgent({ ...s.deps(m), wallMs: 600_000, loop: null, restart: null, design: { stallChecks: 2, max: 1, floorTurns: 0 } }, 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(m.designCalls).toBe(1);
    const call = m.requests.find((r) => r.messages[0].content === DESIGN_SYSTEM)!;
    expect(call.messages).toHaveLength(2);
    expect(call.messages[1].content).toContain('return a - b - 3;');
    expect(s.ledger.ofType('design_switch')).toEqual([expect.objectContaining({ n: 1, turn: 4, ok: true, reverted: ['math.js'] })]);
    const fresh = m.requests.find((r) => r.messages.some((x) => x.content.includes('# New design 1')))!;
    expect(fresh.messages).toHaveLength(2);
    const text = fresh.messages[1].content;
    expect(text.startsWith(m.requests[0].messages[1].content)).toBe(true);
    expect(text).toContain('- add subtracts its arguments');
    expect(text).toContain('add returns the sum a + b');
    expect(text).toContain('.anu/design-1/');
    expect(readFileSync(join(s.root, '.anu', 'design-1', 'math.js'), 'utf8')).toContain('a - b - 3');
    expect(s.math()).toContain('return a + b;');
  });

  test('design switch: a BUG verdict keeps the code and hands the model the diagnosis instead of resetting', async () => {
    const s = setup();
    const m = new Model([
      calls(['set_check', { cmd: CHECK }]),
      calls(['edit', { path: 'math.js', old: 'return a - b;', new: 'return a - b - 1;' }]),
      calls(['edit', { path: 'math.js', old: 'return a - b - 1;', new: 'return a - b - 2;' }]),
      calls(['edit', { path: 'math.js', old: 'return a - b - 2;', new: 'return a - b - 3;' }]), // stalled: review
      calls(['edit', { path: 'math.js', old: 'return a - b - 3;', new: 'return a + b;' }]),
      calls(FINISH),
    ]);
    m.designReply = 'BUG: add subtracts where it should add; change the minus in add to a plus.';
    const res = await runAgent({ ...s.deps(m), wallMs: 600_000, loop: null, restart: null, design: { stallChecks: 2, max: 1, floorTurns: 0 } }, 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(m.designCalls).toBe(1);
    expect(s.ledger.ofType('design_switch')).toEqual([expect.objectContaining({ n: 1, turn: 4, ok: true, kept: true, bug: expect.stringContaining('subtracts') })]);
    expect(existsSync(join(s.root, '.anu', 'design-1'))).toBe(false);
    const next = m.requests.find((r) => r.messages[0].content !== DESIGN_SYSTEM && r.messages.some((x) => x.content.includes('change the minus in add to a plus')))!;
    expect(next.messages.at(-1)!.content).toContain('Keep the design');
    expect(next.messages.some((x) => x.content.includes('# New design'))).toBe(false);
    expect(next.messages.length).toBeGreaterThan(2);
  });

  test('a design call that times out or gets a 5xx is skipped, not fatal: the run goes on and can still finish', async () => {
    for (const err of [new InfraError('LLM request failed after 1 attempts: TimeoutError'), new InfraError('LLM request failed after 2 attempts: HTTP 500')]) {
      const s = setup();
      const m = new Model([
        calls(['set_check', { cmd: CHECK }]),
        calls(['edit', { path: 'math.js', old: 'return a - b;', new: 'return a - b - 1;' }]),
        calls(['edit', { path: 'math.js', old: 'return a - b - 1;', new: 'return a - b - 2;' }]),
        calls(['edit', { path: 'math.js', old: 'return a - b - 2;', new: 'return a + b;' }]),
        calls(FINISH),
      ]);
      m.sideThrow = err;
      const res = await runAgent({ ...s.deps(m), wallMs: 600_000, loop: null, restart: null, design: { stallChecks: 1, max: 1, floorTurns: 0 } }, 'Fix add in math.js');
      expect(m.designCalls).toBe(1);
      expect(res).toMatchObject({ status: 'done', verified: true });
      expect(s.ledger.ofType('design_switch')).toEqual([expect.objectContaining({ ok: false, error: err.message })]);
    }
  }, 20_000);

  test('a loop note that times out falls back to the harness note; the run goes on', async () => {
    const s = setup();
    const file = (add: string, mul: string) => `export function add(a, b) {\n  return ${add};\n}\n\nexport function mul(a, b) {\n  return ${mul};\n}\n`;
    const m = new Model([
      calls(['set_check', { cmd: CHECK }]),
      calls(['write', { path: 'math.js', content: file('a + b', 'a + b + 0') }]),
      calls(['write', { path: 'math.js', content: file('a * b + 1', 'a + b + 2') }]),
      calls(['edit', { path: 'math.js', old: 'return a + b + 2;', new: 'return a * b;' }]),
      calls(['edit', { path: 'math.js', old: 'return a * b + 1;', new: 'return a + b;' }]),
      calls(FINISH),
    ]);
    m.sideThrow = new InfraError('LLM request failed after 1 attempts: TimeoutError');
    const res = await runAgent({ ...s.deps(m), wallMs: 600_000, loop: { checks: 2, tokens: 1e9 } }, 'Fix add in math.js');
    expect(m.loopNotes).toBeGreaterThanOrEqual(1);
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(m.sawText('No note was written at the end of pass')).toBe(true);
  }, 20_000);

  test('design switch: an unusable design reply changes nothing; off by default', async () => {
    const s = setup();
    const script = () => [
      calls(['set_check', { cmd: CHECK }]),
      calls(['edit', { path: 'math.js', old: 'return a - b;', new: 'return a - b - 1;' }]),
      calls(['edit', { path: 'math.js', old: 'return a - b - 1;', new: 'return a - b - 2;' }]),
      calls(['edit', { path: 'math.js', old: 'return a - b - 2;', new: 'return a + b;' }]),
      calls(FINISH),
    ];
    const m = new Model(script());
    m.designReply = 'The design looks fine to me.';
    await runAgent({ ...s.deps(m), wallMs: 600_000, loop: null, restart: null, design: { stallChecks: 1, max: 1, floorTurns: 0 } }, 'Fix add in math.js');
    expect(m.designCalls).toBe(1);
    expect(s.ledger.ofType('design_switch')).toEqual([expect.objectContaining({ ok: false })]);
    expect(s.math()).toContain('return a + b;');
    const s2 = setup();
    const m2 = new Model(script());
    await runAgent({ ...s2.deps(m2), loop: null, restart: null }, 'Fix add in math.js');
    expect(m2.designCalls).toBe(0);
  }, 20_000);

  test('restart-smart is off by default', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(['edit', { path: 'math.js', old: 'return a - b;', new: 'return a - b - 1;' }]), calls(['edit', { path: 'math.js', old: 'return a - b - 1;', new: 'return a - b - 2;' }]), calls(['edit', { path: 'math.js', old: 'return a - b - 2;', new: 'return a + b;' }]), calls(FINISH)]);
    await runAgent({ ...s.deps(m), loop: null }, 'Fix add in math.js');
    expect(s.ledger.ofType('restart')).toHaveLength(0);
  });

  test('a repeated reply that runs bash is left to the command guard', async () => {
    const s = setup();
    const probe = calls(['bash', { cmd: 'node -e "console.log(1)"' }]);
    const m = new Model([structuredClone(probe), structuredClone(probe), calls(FIX), calls(FINISH)]);
    await runAgent({ ...s.deps(m), projectVerify: CHECK }, 'Fix add in math.js');
    expect(s.ledger.ofType('loop')).toHaveLength(0);
  });

  test('turns of only refused repeats get a stop-probing note with the failing check (h2h java/go-counting)', async () => {
    const s = setup();
    const probe = calls(['bash', { cmd: 'node -e "console.log(1)"' }]);
    const m = new Model([...Array.from({ length: 7 }, () => structuredClone(probe)), calls(FIX), calls(FINISH)]);
    await runAgent({ ...s.deps(m), projectVerify: CHECK }, 'Fix add in math.js');
    expect(m.sawText('Stop probing')).toBe(true);
    expect(s.ledger.ofType('nudge').some((n) => n.text === 'stuck: refused repeats')).toBe(true);
  });

  test('with passing project tests the idle end still happens', async () => {
    const s = setup();
    const read = calls(['read', { path: 'test-math.js' }]);
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), ...Array.from({ length: 7 }, () => structuredClone(read))]);
    const res = await runAgent({ ...s.deps(m), projectVerify: CHECK }, 'Fix add in math.js');
    expect(s.ledger.ofType('end')[0].why).toBe('idle');
    expect(res.verified).toBe(true);
  });

  test('failed edits to a repository file after green are not idling (sphinx-8035, gn4)', async () => {
    const s = setup();
    const same = calls(['edit', { path: 'math.js', old: 'return a + b;', new: 'return a + b;' }]);
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), ...Array.from({ length: 7 }, () => structuredClone(same)), calls(FINISH)]);
    await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('new is identical to old')).toBe(true);
    expect(s.ledger.ofType('end')[0].why).toBe('finish');
  });

  test('a slow check is told so once (sympy-13878, gn4)', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), calls(FINISH)]);
    await runAgent({ ...s.deps(m), slowCheckMs: 0 }, 'Fix add in math.js');
    const said = m.requests.at(-1)!.messages.filter((x) => x.content.includes('This check took'));
    expect(said).toHaveLength(1);
  });

  test('untracked files written by commands (test databases, caches) do not keep a finished run alive', async () => {
    const s = setup();
    const junk = calls(['bash', { cmd: 'node -e "require(\'fs\').writeFileSync(\'junk.db\', String(Date.now()))"' }]);
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), ...Array.from({ length: 7 }, () => structuredClone(junk))]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(s.ledger.ofType('end')[0].why).toBe('idle');
  });

  test('turns that show test failures after the check passes are not idle: the run is not cut off mid-investigation', async () => {
    const s = setup();
    // Piped through tail, so the exit code is 0 even though tests failed (sphinx-8035, M2).
    const failing = calls(['bash', { cmd: 'node -e "console.log(\'FAILED tests/test_x.py::test_a - TypeError\\n9 failed, 53 passed\')" | tail -2' }]);
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), ...Array.from({ length: 7 }, () => structuredClone(failing)), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(s.ledger.ofType('end')[0].why).toBe('finish');
    expect(res.verified).toBe(true);
  });

  test('new reads and commands after the check passes are work: no hurrying, no early end (35B hono, sqlglot, fastify, marked)', async () => {
    const s = setup();
    const look = (n: number) => calls(['bash', { cmd: `node -e "console.log(${n})"` }]);
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), ...Array.from({ length: 9 }, (_, n) => look(n)), calls(FINISH)]);
    const res = await runAgent({ ...s.deps(m), projectVerify: CHECK }, 'Fix add in math.js');
    expect(m.sawText('Call finish now')).toBe(false);
    expect(s.ledger.ofType('end')[0].why).toBe('finish');
    expect(res).toMatchObject({ status: 'done', verified: true });
  });

  test('going round the same few calls after the check passes is still idling', async () => {
    const s = setup();
    const look = (n: number) => calls(['bash', { cmd: `node -e "console.log(${n % 2})"` }]);
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), ...Array.from({ length: 12 }, (_, n) => look(n))]);
    await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('Call finish now')).toBe(true);
    expect(s.ledger.ofType('end')[0].why).toBe('idle');
  });

  test('a plain answer after the check passes ends the run', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), { content: 'Done: add() now adds.' }]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(res.summary).toContain('add() now adds');
  });

  const EXTRA = "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { add } from './math.js';\ntest('add sums negatives', () => assert.strictEqual(add(-2, -3), -5));\n";
  const EXTRA_CHECK = 'node --test test-math.js test-extra.js';

  test('spec audit: the first green finish is sent back once to turn each requirement into an outcome test', async () => {
    const s = setup();
    const m = new Model([
      calls(['set_check', { cmd: CHECK }]),
      calls(FIX),
      calls(FINISH),
      calls(['write', { path: 'test-extra.js', content: EXTRA }], ['set_check', { cmd: EXTRA_CHECK }]),
      calls(FINISH),
    ]);
    const res = await runAgent({ ...s.deps(m), specAudit: true }, 'Fix add in math.js');
    expect(m.sawText('SPEC AUDIT')).toBe(true);
    expect(s.ledger.ofType('spec_audit')).toHaveLength(1);
    expect(s.ledger.ofType('spec_audit_done')[0]).toMatchObject({ changed: ['test-extra.js'] });
    expect(res).toMatchObject({ status: 'done', verified: true });
  });

  test('spec audit: asked once only; a second finish with nothing new is accepted', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), calls(FINISH), calls(FINISH)]);
    const res = await runAgent({ ...s.deps(m), specAudit: true }, 'Fix add in math.js');
    expect(s.ledger.ofType('spec_audit')).toHaveLength(1);
    expect(s.ledger.ofType('spec_audit_done')[0]).toMatchObject({ changed: [] });
    expect(res).toMatchObject({ status: 'done', verified: true });
  });

  test('spec audit: a plain answer after the check passes is audited too', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), { content: 'Done.' }, calls(FINISH)]);
    const res = await runAgent({ ...s.deps(m), specAudit: true }, 'Fix add in math.js');
    expect(m.sawText('SPEC AUDIT')).toBe(true);
    expect(s.ledger.ofType('spec_audit')).toHaveLength(1);
    expect(res).toMatchObject({ status: 'done', verified: true });
  });

  test('spec audit: a finish with no check at all is asked for tests first', async () => {
    const s = setup();
    const m = new Model([calls(FIX), calls(FINISH), calls(['set_check', { cmd: CHECK }]), calls(FINISH)]);
    const res = await runAgent({ ...s.deps(m), specAudit: true }, 'Fix add in math.js');
    expect(m.sawText('SPEC AUDIT')).toBe(true);
    expect(res).toMatchObject({ status: 'done', verified: true });
  });

  test('spec audit: off unless asked; ANU_SPEC_AUDIT=0 turns the default off', () => {
    expect(specAuditFromEnv({})).toBe(true);
    expect(specAuditFromEnv({ ANU_SPEC_AUDIT: '0' })).toBe(false);
    expect(specAuditFromEnv({ ANU_SPEC_AUDIT: '1' })).toBe(true);
  });

  test('a small window compacts into a handover note plus harness facts, and the run still finishes', async () => {
    const big = Array.from({ length: 400 }, (_, i) => `line ${i} ${'x'.repeat(60)}`).join('\n');
    const s = setup({ ...fixtureFiles('js-add'), 'notes.txt': big }, 6000);
    const reads = Array.from({ length: 6 }, (_, i) => calls(['read', { path: 'notes.txt', offset: i * 50 + 1, limit: 50 }]));
    const m = new Model([calls(['set_check', { cmd: CHECK }]), ...reads, calls(FIX), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(m.compactions).toBeGreaterThan(0);
    const compacts = s.ledger.ofType('compact');
    expect(compacts.length).toBe(m.compactions);
    for (const c of compacts) expect(Number(c.after)).toBeLessThan(Number(c.before));
    const after = m.requests.find((r) => r.messages[1]?.content.includes('Handover note'));
    expect(after?.messages[1].content).toContain('Facts recorded by the harness');
    expect(after?.messages[1].content).toContain(CHECK);
    // Every request the run sent fit in the window, counting the reply's reserve.
    for (const r of m.requests) {
      const est = r.messages.reduce((t, x) => t + Math.ceil((x.content.length + JSON.stringify(x.toolCalls ?? []).length) / 3.2) + 6, 0);
      expect(est + (r.maxTokens ?? 0)).toBeLessThanOrEqual(6000 + 500);
    }
  });

  test('a model that only explores is told to register a check, and a repeated probe is called out', async () => {
    const s = setup();
    const probe = calls(['bash', { cmd: 'node -e "console.log(1+1)"' }]);
    const explore = Array.from({ length: 8 }, () => structuredClone(probe));
    const m = new Model([...explore, calls(['set_check', { cmd: CHECK }]), calls(FIX), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res.verified).toBe(true);
    expect(m.sawText('investigating without a check')).toBe(true);
    expect(m.sawText('3 times')).toBe(true);
    // Probes 5-7 were refused repeats, so the stuck note (turn 7) comes before the no-check nudge (turn 8).
    expect(s.ledger.ofType('nudge').map((n) => n.text === "stuck: refused repeats")).toEqual([true, false]);
  });

  test('rewriting an untracked check script counts as a change: the check reruns and can go green', async () => {
    const s = setup();
    const wrong = "import { add } from './math.js';\nif (add(1, 1) !== 3) process.exit(1);\n";
    const right = "import { add } from './math.js';\nif (add(1, 1) !== 2) process.exit(1);\n";
    const m = new Model([
      calls(['write', { path: 'check.mjs', content: wrong }]),
      calls(['set_check', { cmd: 'node check.mjs' }]),
      calls(FIX),
      calls(['write', { path: 'check.mjs', content: right }]),
      calls(FINISH),
    ]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.sawText('Check `node check.mjs` after this change: exit 0')).toBe(true);
    expect(res).toMatchObject({ status: 'done', verified: true });
  });

  test('an agent request may run until the deadline, and one that runs it out ends the run as out of time', async () => {
    const s = setup();
    const seen: ChatRequest[] = [];
    let k = 0;
    const llm: LLM = {
      async chat(req) {
        seen.push(req);
        if (k++ === 0) return { content: '', toolCalls: (calls(['read', { path: 'math.js' }], ['set_check', { cmd: CHECK }]) as ChatResult).toolCalls, parseFailures: 0, usage: { prompt: 0, completion: 5 } };
        await Bun.sleep(1600);
        throw new InfraError('LLM request failed after 1 attempts: TimeoutError');
      },
    };
    const res = await runAgent({ ...s.deps(llm), wallMs: 1500 }, 'Fix add in math.js');
    expect(seen[0].timeoutMs).toBeGreaterThanOrEqual(1000);
    expect(res.status).not.toBe('infra_error');
    expect(s.ledger.ofType('end').at(-1)).toMatchObject({ why: 'limit' });
  });

  test('the request time limit follows the time left, not a fixed cap', async () => {
    const s = setup();
    const m = new Model([calls(['read', { path: 'math.js' }], ['set_check', { cmd: CHECK }]), calls(FIX), calls(FINISH)]);
    await runAgent({ ...s.deps(m), wallMs: 900_000 }, 'Fix add in math.js');
    expect(m.requests[0].timeoutMs).toBeGreaterThan(800_000);
  });

  test('a reply cut off at the output limit raises the cap to the free room and says how to write a big file', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: CHECK }]), { content: '', truncated: true }, calls(FIX), calls(FINISH)]);
    const res = await runAgent(s.deps(m), 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    const reserve = m.requests[0].maxTokens!;
    expect(reserve).toBe(Math.floor(32768 * 0.2));
    expect(m.requests[1].maxTokens).toBe(reserve);
    const next = m.requests[2];
    expect(next.maxTokens!).toBeGreaterThan(reserve);
    expect(next.messages.at(-1)!.content).toContain('skeleton');
    expect(next.messages.at(-1)!.content).toContain(`${reserve} tokens`);
    // Still inside the window with a margin, by the same estimate the session uses.
    const est = next.messages.reduce((t, x) => t + Math.ceil((x.content.length + JSON.stringify(x.toolCalls ?? []).length) / 3.2) + 6, 0);
    expect(est + next.maxTokens!).toBeLessThanOrEqual(32768 * 0.92);
    expect(s.ledger.ofType('output_cut')).toEqual([expect.objectContaining({ cap: reserve })]);
  });

  test('a transient 5xx on a turn is retried with backoff; the run finishes', async () => {
    const s = setup();
    let fails = 2;
    const m = new Model([calls(['read', { path: 'math.js' }], ['set_check', { cmd: CHECK }]), calls(FIX), calls(FINISH)]);
    const llm: LLM = {
      async chat(req) {
        if (m.requests.length === 1 && fails-- > 0) throw new InfraError('LLM request failed after 2 attempts: HTTP 500');
        return m.chat(req);
      },
    };
    const res = await runAgent({ ...s.deps(llm), transientBackoffMs: [0, 0, 0] }, 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(s.ledger.ofType('transient_retry')).toHaveLength(2);
  });

  test('transient failures past the retry budget, and rejections, still end the run as infra_error', async () => {
    const s = setup();
    const llm: LLM = { async chat() { throw new InfraError('LLM request failed after 2 attempts: HTTP 503'); } };
    const res = await runAgent({ ...s.deps(llm), transientBackoffMs: [0, 0] }, 'Fix add in math.js');
    expect(res.status).toBe('infra_error');
    expect(s.ledger.ofType('transient_retry')).toHaveLength(2);
    expect(isTransient(new InfraError('LLM request rejected: HTTP 401'))).toBe(false);
    expect(isTransient(new InfraError('LLM request failed after 1 attempts: TimeoutError'))).toBe(false);
    expect(isTransient(new InfraError('LLM request failed after 2 attempts: network error'))).toBe(true);
  });

  test('a run cut off by an infrastructure error resumes from its session file with its check', async () => {
    const s = setup();
    const first = new Model([calls(['read', { path: 'math.js' }], ['set_check', { cmd: CHECK }]), 'infra']);
    const r1 = await runAgent(s.deps(first), 'Fix add in math.js');
    expect(r1.status).toBe('infra_error');
    expect(r1.summary).toContain('anu resume');

    const second = new Model([calls(FIX), calls(FINISH)]);
    const r2 = await resumeAgent(s.deps(second));
    expect(r2).toMatchObject({ status: 'done', verified: true, changed: ['math.js'] });
    expect(second.requests[0].messages.some((x) => x.content.includes('Fix add in math.js'))).toBe(true);
    expect(second.sawText('has now resumed')).toBe(true);
    expect(second.sawText('CHECK PASSED')).toBe(true);
  });
});

describe('library index in the loop', () => {
  const JAR = '/root/.gradle/caches/modules-2/files-2.1/io.reactivex.rxjava2/rxjava/2.2.12/abc/rxjava-2.2.12.jar';
  const WARM = ['Function', 'BiFunction', 'Function3']
    .map((c) => `class\tio.reactivex.functions\t${c}\t\t${JAR}`)
    .join('\n');
  const JAVAC = [
    '/work/src/main/java/Hangman.java:3: error: cannot find symbol',
    'import io.reactivex.functions.Function2;',
    '                             ^',
    '  symbol:   class Function2',
    '  location: package io.reactivex.functions',
    '1 error',
  ].join('\n');

  test('a failed command gets the missing-name hint, lookup answers, and the tool is offered', async () => {
    const { LibIndex } = await import('../../src/libindex/index');
    const { Store } = await import('../../src/libindex/store');
    const run = async (script: string) =>
      script.includes("'io.reactivex.functions.BiFunction'")
        ? { code: 0, output: 'public interface io.reactivex.functions.BiFunction<T1, T2, R> {\n  public abstract R apply(T1, T2);\n}', timedOut: false }
        : !script.startsWith('javap') && script.includes('modules-2')
          ? { code: 0, output: WARM, timedOut: false }
          : { code: 1, output: '', timedOut: false };
    const lib = new LibIndex(new Store(':memory:'), run, ['java']);
    await lib.warm();
    const s = setup({ ...fixtureFiles('js-add'), 'err.txt': `${JAVAC}\n` });
    const m = new Model([
      calls(['bash', { cmd: 'cat err.txt; exit 1' }], ['lookup', { query: 'io.reactivex.functions.BiFunction' }]),
      calls(['set_check', { cmd: CHECK }]),
      calls(FIX),
      calls(FINISH),
    ]);
    const res = await runAgent({ ...s.deps(m), lib }, 'Fix add in math.js');
    expect(res).toMatchObject({ status: 'done', verified: true });
    expect(m.requests[0].tools?.some((t) => t.name === 'lookup')).toBe(true);
    expect(m.sawText('`Function2` does not exist in io.reactivex.functions')).toBe(true);
    expect(m.sawText('BiFunction<T1, T2, R>')).toBe(true);
    expect(m.sawText('`io.reactivex.functions.BiFunction` (java) contains:')).toBe(true);
    const ledger = readFileSync(join(s.root, '.anu', 'runs', 'r1', 'ledger.jsonl'), 'utf8');
    expect(ledger).toContain('"libindex_hint"');
    expect(ledger).toContain('"lookup"');
  });

  test('without an index the lookup tool is not offered', async () => {
    const s = setup();
    const m = new Model([calls(['set_check', { cmd: CHECK }]), calls(FIX), calls(FINISH)]);
    await runAgent(s.deps(m), 'Fix add in math.js');
    expect(m.requests[0].tools?.some((t) => t.name === 'lookup')).toBe(false);
  });
});
