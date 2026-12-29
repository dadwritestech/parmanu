import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AgentDeps, runAgent } from '../../src/agent/agent';
import { changeView, notesVerdict, noteText, parseReview, putBack, refuseForReview, reviewFromEnv, saveTree, testRuns, unseenVersions, reviewRequest, reviewMessage } from '../../src/agent/codereview';
import { CASES, casesFromEnv, casesNote, parseCases, untested } from '../../src/agent/cases';
import { startNudgeFromEnv } from '../../src/agent/startnudge';
import { HeadlessAsker } from '../../src/ask/asker';
import { snapshotBaseline } from '../../src/git/git';
import { Ledger } from '../../src/ledger/ledger';
import { InfraError } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';
import type { ChatRequest, ChatResult, LLM, Message } from '../../src/llm/types';
import { fixtureFiles, makeRepo } from '../helpers/repo';

type Step = [string, Record<string, unknown>] | string | Error;
const FIX: Step = ['edit', { path: 'math.js', old: 'return a - b;', new: 'return a + b;' }];
const DONE: Step = ['finish', { summary: 'fixed add' }];
const CLEAN = 'REQUIREMENTS\n- add adds: MET, ran it\nPROBLEMS\nNO PROBLEMS';
const BAD = 'REQUIREMENTS\n- docs: NOT MET\nPROBLEMS\n1. WHERE: math.js:1\n   WRONG: no docs\n   SEEN: read it\n   FIX: add a comment';

/** Two scripts: the reviewer's requests are the ones whose system message is the reviewer's. */
class Two implements LLM {
  builder: ChatRequest[] = [];
  reviewer: ChatRequest[] = [];
  lister: ChatRequest[] = [];
  /** What the case lister answers; the last one is repeated. */
  list: Step[] = ['CASES\nNONE'];
  /** Runs before each builder reply, with its number from 1. */
  onBuild: (n: number) => void = () => {};
  constructor(private build: Step[], private review: Step[]) {}
  async chat(req: ChatRequest): Promise<ChatResult> {
    if (req.messages[0].content.includes('you list the cases')) {
      this.lister.push(structuredClone(req));
      const s = this.list.length > 1 ? this.list.shift()! : this.list[0];
      if (s instanceof Error) throw s;
      const base = { parseFailures: 0, usage: { prompt: 0, completion: 5 } };
      return typeof s === 'string' ? { ...base, content: s, toolCalls: [] } : { ...base, content: '', toolCalls: [{ id: `l${this.lister.length}`, name: s[0], args: s[1] }] };
    }
    const mine = req.messages[0].content.includes('reviewing a change');
    (mine ? this.reviewer : this.builder).push(structuredClone(req));
    if (!mine) this.onBuild(this.builder.length);
    const s = (mine ? this.review : this.build).shift();
    if (s === undefined) throw new Error(`${mine ? 'reviewer' : 'builder'} script ran out`);
    if (s instanceof Error) throw s;
    const base = { parseFailures: 0, usage: { prompt: 0, completion: 5 } };
    if (typeof s === 'string') return { ...base, content: s, toolCalls: [] };
    return { ...base, content: '', toolCalls: [{ id: `c${this.builder.length}-${this.reviewer.length}`, name: s[0], args: s[1] }] };
  }
}

async function run(build: Step[], review: Step[], more: Partial<AgentDeps> = {}, onBuild?: (n: number) => void, list?: Step[]) {
  const root = makeRepo(fixtureFiles('js-add'));
  const dir = join(root, '.anu', 'runs', 'r1');
  const ledger = new Ledger(join(dir, 'ledger.jsonl'));
  const m = new Two(build, review);
  if (onBuild) m.onBuild = onBuild;
  if (list) m.list = list;
  const res = await runAgent(
    { root, llm: m, profile: profileFor('fake'), asker: new HeadlessAsker(), ledger, wallMs: 3_600_000, includeGlobal: false, window: 32768, sessionPath: join(dir, 'session.jsonl'), design: null, review: true, ...more },
    'add() must add, and document it',
  );
  return { root, m, ledger, res };
}
const has = (r: ChatRequest, t: string) => r.messages.some((x) => x.content.includes(t));

describe('fresh reviewer', () => {
  test('sees the request and the change, not the history; the builder keeps its history and gets the findings', async () => {
    const r = await run([FIX, DONE, ['edit', { path: 'math.js', old: 'return a + b;', new: 'return a + b; // sum' }], DONE], [BAD, CLEAN]);
    expect(r.res.status).toBe('done');
    const first = r.m.reviewer[0];
    expect(first.messages).toHaveLength(2);
    expect(has(first, 'document it') && has(first, '+  return a + b;')).toBe(true);
    expect(has(r.m.reviewer[1], 'Your earlier findings') && has(r.m.reviewer[1], 'WRONG: no docs')).toBe(true);
    const after = r.m.builder[2];
    expect(has(after, 'WRONG: no docs')).toBe(true);
    expect(after.messages.slice(0, r.m.builder[1].messages.length)).toEqual(r.m.builder[1].messages);
  });
  test('nothing found ends the run at once; nothing changed after a review ends it without a second one', async () => {
    const clean = await run([FIX, DONE], [CLEAN]);
    expect(clean.m.reviewer).toHaveLength(1);
    const kept = await run([FIX, DONE, DONE], [BAD]);
    expect([kept.m.reviewer.length, kept.res.status]).toEqual([1, 'done']);
  });
  test('two reviews at most, whatever the second one finds', async () => {
    const edit = (o: string, n: string): Step => ['edit', { path: 'math.js', old: o, new: n }];
    const r = await run([FIX, DONE, edit('a + b;', 'a + b; // 1'), DONE, edit('// 1', '// 2'), DONE], [BAD, BAD]);
    expect([r.m.reviewer.length, r.res.status]).toEqual([2, 'done']);
  });
  test('what the reviewer writes and overwrites is put back, and git writes are refused', async () => {
    const r = await run([FIX, DONE], [['bash', { cmd: 'echo x > probe.js; echo broken > math.js' }], ['bash', { cmd: 'git checkout -- .' }], CLEAN]);
    expect(existsSync(join(r.root, 'probe.js'))).toBe(false);
    expect(readFileSync(join(r.root, 'math.js'), 'utf8')).toContain('return a + b;');
    expect(has(r.m.reviewer[2], 'Refused: the review must not change')).toBe(true);
  });
  test('the reviewer has no edit tool', async () => {
    const r = await run([FIX, DONE], [['edit', { path: 'math.js', old: 'a', new: 'b' }], CLEAN]);
    expect(r.m.reviewer[0].tools!.map((t) => t.name).sort()).toEqual(['bash', 'glob', 'grep', 'note_problem', 'read']);
    expect(has(r.m.reviewer[1], 'There is no edit here')).toBe(true);
  });
  test('a reviewer that never answers in form stops after three tries, also when it goes back to calling tools', async () => {
    const read: Step = ['read', { path: 'math.js' }];
    const r = await run([FIX, DONE], ['looks fine to me', read, read]);
    expect([r.m.reviewer.length, r.res.status]).toEqual([3, 'done']);
    expect(has(r.m.reviewer[2], 'Not run: the review is over')).toBe(true);
  });
  test('a failed review call does not fail the run', async () => {
    const r = await run([FIX, DONE], [new InfraError('server gone')]);
    expect(r.res.status).toBe('done');
    expect(r.ledger.ofType('review')[0]).toMatchObject({ ok: false, error: 'server gone' });
  });
  test('a finish that was sent back for a failing check still gets its review', async () => {
    const r = await run([['set_check', { cmd: 'node -e "process.exit(1)"' }], FIX, DONE, DONE, DONE], [BAD]);
    expect(r.m.reviewer).toHaveLength(1);
    expect(has(r.m.builder[4], 'REVIEW before finishing')).toBe(true);
  });
  test('off by default, and with too little time left', async () => {
    expect((await run([FIX, DONE], [], { review: undefined })).m.reviewer).toHaveLength(0);
    expect((await run([FIX, DONE], [], { wallMs: 300_000 })).m.reviewer).toHaveLength(0);
    expect([reviewFromEnv({}), reviewFromEnv({ ANU_REVIEW: '1' })]).toEqual([false, true]);
  });
});

const NOTE: Step = ['note_problem', { where: 'math.js:1', wrong: 'no docs', seen: 'read it' }];
const READ: Step = ['read', { path: 'math.js' }];
const TIMEOUT = new InfraError('LLM request failed after 1 attempts: TimeoutError');

describe('a review that is cut off', () => {
  test('its notes reach the builder', async () => {
    const r = await run([FIX, DONE, DONE], [NOTE, new InfraError('server gone')]);
    expect(has(r.m.builder[2], '1. WHERE: math.js:1\n   WRONG: no docs\n   SEEN: read it')).toBe(true);
    expect(r.ledger.ofType('review')[0]).toMatchObject({ ok: false, error: 'server gone', findings: expect.stringContaining('no docs') });
  });
  test('after a timeout it is asked once for an answer, with little thinking', async () => {
    const r = await run([FIX, DONE, DONE], [READ, TIMEOUT, BAD]);
    expect(has(r.m.reviewer[2], 'time for this review is up')).toBe(true);
    expect(r.m.reviewer[2].thinkBudget).toBeLessThan(r.m.reviewer[1].thinkBudget!);
    expect(r.ledger.ofType('review')[0]).toMatchObject({ ok: true });
    const twice = await run([FIX, DONE], [TIMEOUT, TIMEOUT]);
    expect([twice.m.reviewer.length, twice.res.status]).toEqual([2, 'done']);
  });
  test('a finished answer counts, not the notes: the reviewer may have taken one back', async () => {
    const r = await run([FIX, DONE], [NOTE, CLEAN]);
    expect([r.m.builder.length, r.res.status]).toEqual([2, 'done']);
  });
  test('an empty note is not kept', () => {
    expect(noteText({ where: 'a.js:1' })).toBeNull();
    expect(notesVerdict([])).toBe('');
  });
});

describe('by the clock', () => {
  // The clock is moved, not waited for: before the builder's n-th reply, `min` minutes of the hour have gone.
  const at = (marks: Record<number, number>) => {
    const t0 = Date.now();
    return (n: number) => { if (marks[n] !== undefined) setSystemTime(new Date(t0 + marks[n] * 60_000)); };
  };
  afterEach(() => setSystemTime());

  test('a run still working at 70% of its time is reviewed then, and again at the finish', async () => {
    const more: Step = ['edit', { path: 'math.js', old: 'return a + b;', new: 'return a + b; // sum' }];
    const r = await run([FIX, READ, more, DONE], [BAD, CLEAN], {}, at({ 2: 43 }));
    expect(r.ledger.ofType('review').map((e) => (e as { midway?: boolean }).midway)).toEqual([true, false]);
    expect(has(r.m.reviewer[0], 'Still working')).toBe(true);
    expect(has(r.m.builder[2], 'REVIEW while you work. You have about 17 minutes left')).toBe(true);
    expect(has(r.m.builder[1], 'REVIEW')).toBe(false);
  });
  test('not before then, not when it had one, not when only trial scripts exist', async () => {
    expect((await run([FIX, READ, DONE], [CLEAN], {}, at({ 2: 40 }))).ledger.ofType('review')).toMatchObject([{ midway: false }]);
    expect((await run([FIX, DONE, READ, DONE], [BAD], {}, at({ 3: 43 }))).m.reviewer).toHaveLength(1);
    const trial: Step = ['write', { path: 'tmp_try.js', content: 'console.log(1)' }];
    expect((await run([trial, READ, DONE, DONE], [CLEAN], {}, at({ 2: 43, 3: 56 }))).m.reviewer).toHaveLength(0);
  });
  test('the start reminder comes when no project file has changed, once per mark', async () => {
    const said = (r: ChatRequest) => r.messages.filter((x) => x.content.startsWith('TIME:')).length;
    const trial: Step = ['write', { path: 'tmp_try.js', content: 'console.log(1)' }];
    const r = await run([trial, READ, READ, READ, FIX, READ, DONE], [], { review: undefined, startNudge: true }, at({ 2: 11, 4: 31, 6: 40 }));
    expect(r.m.builder.map(said)).toEqual([0, 0, 1, 1, 2, 2, 2]);
    expect(has(r.m.builder[2], '11 of 60 minutes')).toBe(true);
    const early = await run([FIX, READ, DONE], [], { review: undefined, startNudge: true }, at({ 2: 31 }));
    expect(said(early.m.builder[2])).toBe(0);
    const off = await run([READ, FIX, DONE], [], { review: undefined }, at({ 1: 31 }));
    expect(said(off.m.builder[2])).toBe(0);
    expect([startNudgeFromEnv({}), startNudgeFromEnv({ ANU_START: '1' })]).toEqual([false, true]);
  });
});

describe('review helpers', () => {
  test('parseReview', () => {
    expect(parseReview(CLEAN).kind).toBe('clean');
    expect(parseReview(`<think>PROBLEMS\n1. x</think>${CLEAN}`).kind).toBe('clean');
    expect(parseReview(BAD)).toMatchObject({ kind: 'problems', text: expect.stringMatching(/^1\. WHERE: math\.js:1/) });
    expect(parseReview('**REQUIREMENTS**\n- a: MET\n\n## PROBLEMS\n**1. WHERE: x**').kind).toBe('problems');
    expect(parseReview('REQUIREMENTS\n- changelog: NOT MET, none\nPROBLEMS\nNO PROBLEMS')).toEqual({ kind: 'problems', text: '- changelog: NOT MET, none' });
    expect(parseReview('All good!').kind).toBe('unusable');
  });
  test('refuseForReview lets git reads through', () => {
    for (const c of ['git stash', 'cd x && git -C . checkout -- a', 'git commit -am x']) expect(refuseForReview(c)).not.toBeNull();
    for (const c of ['git diff HEAD', 'git show HEAD:a.js', 'git log --oneline -3', 'grep commit a.js']) expect(refuseForReview(c)).toBeNull();
  });
  test('saveTree and putBack keep bytes that are not text, and a deletion', () => {
    const root = makeRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' });
    const base = snapshotBaseline(root);
    const bytes = Buffer.from([0, 255, 254, 128]);
    writeFileSync(join(root, 'new.bin'), bytes);
    require('node:fs').rmSync(join(root, 'b.txt'));
    const saved = saveTree(root, base);
    writeFileSync(join(root, 'new.bin'), 'x');
    writeFileSync(join(root, 'b.txt'), 'back');
    writeFileSync(join(root, 'c.txt'), 'changed');
    expect(putBack(root, base, saved)).toEqual(['b.txt', 'c.txt', 'new.bin']);
    expect(readFileSync(join(root, 'new.bin')).equals(bytes)).toBe(true);
    expect(existsSync(join(root, 'b.txt'))).toBe(false);
    expect(readFileSync(join(root, 'c.txt'), 'utf8')).toBe('c\n');
    expect(changeView(root, base, 10_000)).toContain('NEW FILE new.bin\n(binary file)');
    expect(changeView(root, base, 30)).toContain('not shown for length');
  });
  test('testRuns takes the test commands with their output', () => {
    const call = (id: string, cmd: string): Message => ({ role: 'assistant', content: '', toolCalls: [{ id, name: 'bash', args: { cmd } }] });
    const out = (id: string, content: string): Message => ({ role: 'tool', toolCallId: id, content });
    expect(testRuns([call('1', 'ls'), out('1', 'files'), call('2', 'pytest -q'), out('2', '3 failed')])).toBe('$ pytest -q\n3 failed');
  });
});

describe('claims from memory', () => {
  test('a finding keeps what it assumes, and an empty assumption is left out', () => {
    expect(noteText({ where: 'a:1', wrong: 'w', seen: 's', fix: 'f', assumes: 'sentinel() takes doc' })).toContain('ASSUMES: sentinel() takes doc');
    expect(noteText({ where: 'a:1', wrong: 'w', seen: 's', assumes: 'NONE.' })).not.toContain('ASSUMES');
  });

  test('a Python version that is not installed is pointed out', () => {
    const fix = 'FIX: pass doc (mirroring Python 3.15\'s `sentinel(name, doc=None)`)';
    expect(unseenVersions(fix, ['Python 3.13.14'])).toContain('Python 3.15. Only 3.13 is installed');
    expect(unseenVersions(fix, ['Python 3.15.0'])).toBe('');
    expect(unseenVersions(fix, ['Node v22.1.0'])).toBe('');
    expect(unseenVersions('no version', ['Python 3.13.14'])).toBe('');
  });

  test('the reviewer hears the check results and versions; the builder is told to test claims', () => {
    const r = reviewRequest({ task: 't', change: 'c', tests: '', before: [], checks: ['`mypy` passes'], versions: ['Python 3.13.14'] });
    expect(r).toContain('- `mypy` passes');
    expect(r).toContain('Python 3.13.14');
    expect(r).toContain('ASSUMES:');
    expect(reviewMessage('x')).toContain('may be from memory and wrong');
  });
});

describe('the cases the request names', () => {
  const LIST = 'CASES\n1. add(1, 2) -> 3\n2. add(-1, "2") -> error';
  const marked = (two: string, problems = 'NO PROBLEMS') => `REQUIREMENTS\n- add adds: MET, ran it\nCASES\n1. TEST math.test.js adds\n2. ${two}\nPROBLEMS\n${problems}`;
  const NO = marked('NO TEST, it printed 12');
  const ON = { caseList: true };
  const edit: Step = ['edit', { path: 'math.js', old: 'return a + b;', new: 'return a + b; // sum' }];

  test('are listed before any code, by someone who sees only the request, and reach the builder and the reviewer', async () => {
    const r = await run([FIX, DONE], [marked('TEST math.test.js refuses text')], ON, undefined, [['read', { path: 'math.js' }], LIST]);
    expect(r.m.lister[0].tools!.map((t) => t.name).sort()).toEqual(['glob', 'grep', 'read']);
    expect(has(r.m.lister[0], 'document it') && has(r.m.lister[1], 'return a - b;')).toBe(true);
    expect(r.m.builder[0].messages).toHaveLength(2);
    expect(r.m.builder[0].messages[1].content).toContain('2. add(-1, "2") -> error');
    expect(has(r.m.reviewer[0], '2. add(-1, "2") -> error')).toBe(true);
    expect([r.m.reviewer.length, r.res.status]).toEqual([1, 'done']);
  });
  test('one without a test sends the builder back even when the reviewer found no problem', async () => {
    const r = await run([FIX, DONE, edit, DONE], [NO, marked('TEST math.test.js refuses text')], ON, undefined, [LIST]);
    const back = r.m.builder[2].messages.at(-1)!.content;
    expect(back).toContain('CASES WITHOUT A TEST\n- add(-1, "2") -> error\n  Reviewer: it printed 12');
    expect(back).not.toContain('add(1, 2) -> 3');
    expect([r.m.reviewer.length, r.res.status]).toEqual([2, 'done']);
  });
  test('a list that fails, never comes or is empty does not stop the run', async () => {
    for (const list of [[new InfraError('LLM request failed: 500')], ['no idea'], [['read', { path: 'math.js' }]], ['CASES\nNONE']] as Step[][]) {
      const r = await run([FIX, DONE], [CLEAN], ON, undefined, list);
      expect(r.res.status).toBe('done');
      expect(has(r.m.builder[0], '# Cases to test')).toBe(false);
      expect(has(r.m.reviewer[0], '# Cases the request names') || has(r.m.reviewer[0], 'NO TEST')).toBe(false);
      expect(r.m.lister.length).toBeLessThanOrEqual(CASES.turns + 2);
    }
  });
  test('off by default, also with the reviewer on', async () => {
    const r = await run([FIX, DONE], [CLEAN], {}, undefined, [LIST]);
    expect([r.m.lister.length, r.m.reviewer.length, r.res.status]).toEqual([0, 1, 'done']);
    expect([casesFromEnv({}), casesFromEnv({ ANU_REVIEW: '1' }), casesFromEnv({ ANU_CASES: '1' })]).toEqual([false, false, true]);
  });
  test('not asked for without the reviewer, or in a short run', async () => {
    expect((await run([FIX, DONE], [], { ...ON, review: false }, undefined, [LIST])).m.lister).toHaveLength(0);
    expect((await run([FIX, DONE], [CLEAN], { ...ON, wallMs: 14 * 60_000 }, undefined, [LIST])).m.lister).toHaveLength(0);
  });
  test('parseCases', () => {
    expect(parseCases('<think>CASES\n1. no</think>**CASES**\n1. a -> b\n2) **c** -> d')).toEqual(['a -> b', 'c** -> d']);
    expect(parseCases('## CASES\nNONE')).toEqual([]);
    expect(parseCases('1. a -> b')).toBeNull();
    expect(parseCases('CASES\nI am not sure')).toBeNull();
    expect(parseCases(`CASES\n${Array.from({ length: 40 }, (_, i) => `${i + 1}. x`).join('\n')}`)).toHaveLength(CASES.max);
    expect(casesNote([])).toBe('');
  });
  test('untested reads only the CASES part and only numbers on the list', () => {
    const cases = ['a -> b', 'c -> d', 'e -> f'];
    expect(untested('CASES\n1. TEST x\n**2.** NO TEST\n- 3: NO TEST - hangs\n9. NO TEST\nPROBLEMS\n1. NO TEST', cases)).toEqual(['- c -> d', '- e -> f\n  Reviewer: hangs']);
    expect(untested('PROBLEMS\n1. NO TEST', cases)).toEqual([]);
  });
  test('a numbered problem and an untested case are both sent', () => {
    const v = parseReview(marked('NO TEST', '1. WHERE: a.js:1\n   WRONG: x'), ['one', 'two']);
    expect(v.kind === 'problems' && v.text.includes('WRONG: x') && v.text.includes('- two')).toBe(true);
    expect(parseReview(marked('TEST y'), ['one', 'two'])).toEqual({ kind: 'clean' });
  });
});
