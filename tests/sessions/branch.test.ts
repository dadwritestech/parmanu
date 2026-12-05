import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Session } from '../../src/agent/session';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import type { LLM } from '../../src/llm/types';
import { ChatRuntime } from '../../src/runtime/chat';
import { addTurn, copyRun, lineCount, readInfo, readTurns, writeInfo } from '../../src/sessions/turns';
import { FakeLLM, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

function runtime(llm: LLM, root = makeRepo(fixtureFiles('js-add')), runsDir?: string) {
  return new ChatRuntime({
    root,
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0' },
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => llm,
    runsDir,
  });
}

const userTexts = (path: string) => Session.load(path).messages.filter((m) => m.role === 'user').map((m) => m.content);

describe('turn marks and run copies', () => {
  test('lineCount counts complete lines only', () => {
    const d = mkdtempSync(join(tmpdir(), 'parmanu-turns-'));
    expect(lineCount(join(d, 'none'))).toBe(0);
    writeFileSync(join(d, 'f'), 'a\nb\nc');
    expect(lineCount(join(d, 'f'))).toBe(2);
  });

  test('copyRun at turn k keeps the lines before message k, the earlier marks and their labels', () => {
    const src = mkdtempSync(join(tmpdir(), 'parmanu-src-'));
    writeFileSync(join(src, 'session.jsonl'), 'l1\nl2\nl3\nl4\n');
    addTurn(src, { line: 0, text: 'one', at: 1 });
    addTurn(src, { line: 2, text: 'two', at: 2 });
    writeInfo(src, { name: 'work', labels: { '0': 'start', '1': 'later' } });
    const dst = join(mkdtempSync(join(tmpdir(), 'parmanu-dst-')), 'run');
    copyRun(src, dst, 1);
    expect(readFileSync(join(dst, 'session.jsonl'), 'utf8')).toBe('l1\nl2\n');
    expect(readTurns(dst).map((t) => t.text)).toEqual(['one']);
    expect(readInfo(dst)).toEqual({ name: 'work (fork)', labels: { '0': 'start' } });
    const first = join(mkdtempSync(join(tmpdir(), 'parmanu-dst-')), 'run');
    copyRun(src, first, 0);
    expect(existsSync(join(first, 'session.jsonl'))).toBe(false);
    const clone = join(mkdtempSync(join(tmpdir(), 'parmanu-dst-')), 'run');
    copyRun(src, clone, null);
    expect(readFileSync(join(clone, 'session.jsonl'), 'utf8')).toBe('l1\nl2\nl3\nl4\n');
    expect(readTurns(clone)).toHaveLength(2);
    expect(() => copyRun(src, clone, 5)).toThrow('no message 6');
  });
});

describe('ChatRuntime branches', () => {
  test('each message leaves a mark; fork goes back to before a message and returns its text', async () => {
    const rt = runtime(new FakeLLM([say('a1'), say('a2'), say('a3')]));
    await rt.prompt('first');
    await rt.prompt('second');
    const old = rt.state().runId;
    expect(rt.turnList().map((t) => t.text)).toEqual(['first', 'second']);
    expect(rt.turnList()[0]!.line).toBe(0);
    expect(rt.fork(1)).toBe('second');
    expect(rt.state().runId).not.toBe(old);
    expect(rt.info().parent).toEqual({ run: old, turn: 1 });
    const users = userTexts(join(rt.runDir(), 'session.jsonl'));
    expect(users.at(-1)).not.toBe('second');
    await rt.prompt('second, again');
    const after = userTexts(join(rt.runDir(), 'session.jsonl'));
    expect(after.at(-1)).toBe('second, again');
    expect(after).not.toContain('second');
    // The run it left is untouched.
    expect(userTexts(join(rt.runDir(old), 'session.jsonl')).at(-1)).toBe('second');
  });

  test('navigate with restoreFiles puts the work tree back as it was when the message was sent', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    const rt = runtime(new FakeLLM([say('a1'), say('a2')]), root);
    const orig = readFileSync(join(root, 'math.js'), 'utf8');
    await rt.prompt('first');
    writeFileSync(join(root, 'math.js'), 'v2\n');
    await rt.prompt('second');
    writeFileSync(join(root, 'math.js'), 'v3\n');
    writeFileSync(join(root, 'extra.js'), 'new\n');
    const runId = rt.state().runId;
    expect(rt.navigate(1, { restoreFiles: true })).toBe('second');
    expect(readFileSync(join(root, 'math.js'), 'utf8')).toBe('v2\n');
    expect(existsSync(join(root, 'extra.js'))).toBe(false);
    rt.resume(runId);
    rt.navigate(0, { restoreFiles: true });
    expect(readFileSync(join(root, 'math.js'), 'utf8')).toBe(orig);
  });

  test('restoreFiles puts the files back and keeps the conversation', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    const rt = runtime(new FakeLLM([say('a1'), say('a2')]), root);
    await rt.prompt('first');
    writeFileSync(join(root, 'math.js'), 'v2\n');
    await rt.prompt('second');
    writeFileSync(join(root, 'math.js'), 'v3\n');
    const runId = rt.state().runId;
    rt.restoreFiles(1);
    expect(readFileSync(join(root, 'math.js'), 'utf8')).toBe('v2\n');
    expect(rt.state().runId).toBe(runId);
    expect(rt.turnList().map((t) => t.text)).toEqual(['first', 'second']);
    expect(() => rt.restoreFiles(5)).toThrow('no message 6');
  });

  test('a branch summary goes in front of the next message only', async () => {
    const fake = new FakeLLM([say('a1'), say('a2'), say('tried X, failed'), say('a3'), say('a4')]);
    const rt = runtime(fake);
    await rt.prompt('first');
    await rt.prompt('try X');
    const summary = await rt.branchSummary(1, 'the failure');
    expect(summary).toBe('tried X, failed');
    expect(fake.requests[2]!.messages[0]!.content).toContain('[user] try X');
    expect(fake.requests[2]!.messages[0]!.content).toContain('Focus on: the failure');
    rt.navigate(1, { summary });
    await rt.prompt('try Y');
    await rt.prompt('more');
    const users = userTexts(join(rt.runDir(), 'session.jsonl'));
    expect(users.at(-2)).toBe('Summary of a branch of this conversation that was left:\ntried X, failed\n\ntry Y');
    expect(users.at(-1)).toBe('more');
    expect(rt.turnList().map((t) => t.text)).toEqual(['first', 'try Y', 'more']);
  });

  test('clone copies everything; name and label live in info.json', async () => {
    const rt = runtime(new FakeLLM([say('a1')]));
    expect(() => rt.clone()).toThrow('nothing to clone');
    await rt.prompt('first');
    rt.name('my work');
    rt.label(0, 'start');
    const old = rt.state().runId;
    rt.clone();
    expect(rt.state().runId).not.toBe(old);
    expect(rt.info()).toMatchObject({ name: 'my work (clone)', labels: { '0': 'start' }, parent: { run: old, turn: 1 } });
    rt.label(0, '');
    expect(rt.info().labels).toEqual({});
  });

  test('compact rebases the session with a handover note that carries the focus', async () => {
    const fake = new FakeLLM([say('a1'), say('the note')]);
    const rt = runtime(fake);
    const err = await rt.compact().then(() => '', (e: Error) => e.message);
    expect(err).toContain('nothing to compact');
    await rt.prompt('first');
    await rt.compact('the parser');
    expect(String(fake.requests[1]!.messages.at(-1)!.content)).toContain('The user asks the note to focus on: the parser');
    const s = Session.load(join(rt.runDir(), 'session.jsonl'));
    expect(s.compactions).toBe(1);
    expect(s.messages.some((m) => m.content.includes('the note'))).toBe(true);
  });

  test('runsDir moves the run directories', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'parmanu-runs-'));
    const rt = runtime(new FakeLLM([say('a1')]), undefined, dir);
    await rt.prompt('first');
    expect(existsSync(join(dir, rt.state().runId, 'session.jsonl'))).toBe(true);
    expect(existsSync(join(dir, rt.state().runId, 'ledger.jsonl'))).toBe(true);
  });
});
