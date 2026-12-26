import { expect, test, setDefaultTimeout } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failingTests } from '../../src/agent/baseline';
import { failures, testSteps } from '../../src/agent/checks';
import { prove, type ProveInput, proveFromEnv } from '../../src/agent/prove';
import { changedFiles } from '../../src/git/git';
import { runAgent } from '../../src/agent/agent';
import { HeadlessAsker } from '../../src/ask/asker';
import { Ledger } from '../../src/ledger/ledger';
import { OpenAIClient } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';
import { runShell } from '../../src/tools/shell';
import { makeRepo } from '../helpers/repo';

// These start real test processes; the default 5 s is too short on a busy machine.
setDefaultTimeout(60_000);

const TEST = (body: string) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add, mul } from '../math.js';\n${body}\n`;
const FILES = {
  'package.json': JSON.stringify({ type: 'module', scripts: { test: 'npm run lint && npm run unit', lint: 'node lint.js', unit: 'node --test --test-reporter=spec test/*.test.js' } }),
  'lint.js': 'process.exit(1);\n',
  'math.js': 'export const add = (a, b) => a - b;\nexport const mul = (a, b) => a * b;\n',
  'test/math.test.js': TEST("test('multiplies', () => assert.equal(mul(2, 3), 6));\ntest('old failure', () => assert.equal(1, 2));"),
};
const FIXED = 'export const add = (a, b) => a + b;\nexport const mul = (a, b) => a * b;\n';

function setup(change: Record<string, string>, more: Partial<ProveInput> = {}, files: Record<string, string> = FILES) {
  const root = makeRepo(files);
  for (const [f, s] of Object.entries(change)) writeFileSync(join(root, f), s);
  const cmds: string[] = [];
  const input: ProveInput = {
    root,
    base: 'HEAD',
    aside: [],
    before: [],
    backup: join(root, '.git', 'prove-backup'),
    budgetMs: 60_000,
    original: new Map(),
    run: (cmd, ms) => (cmds.push(cmd), runShell(cmd, root, ms)),
    ...more,
  };
  const intact = () => {
    for (const [f, s] of Object.entries(change)) expect(readFileSync(join(root, f), 'utf8')).toBe(s);
    expect(changedFiles(root, 'HEAD')).toEqual(Object.keys(change).sort());
    expect(existsSync(input.backup)).toBe(false);
  };
  return { input, cmds, intact };
}

const NEW = TEST("test('multiplies', () => assert.equal(mul(2, 3), 6));\ntest('old failure', () => assert.equal(1, 2));\ntest('adds', () => assert.equal(add(2, 3), 5));");

test('a fix with a test that fails on the original code passes, old failures and all', async () => {
  const { input, intact } = setup({ 'math.js': FIXED, 'test/math.test.js': NEW });
  expect((await prove(input)).verdict).toBe('ok');
  intact();
});

test('a change that breaks an existing test is sent back with its name only', async () => {
  const { input, intact } = setup({ 'math.js': FIXED.replace('a * b', 'a + b'), 'test/math.test.js': NEW });
  const r = await prove(input);
  expect(r.verdict).toBe('broken');
  expect(r.message).toContain('  multiplies');
  expect(r.message).not.toContain('  old failure\n');
  expect(r.message).not.toContain('npm run lint');
  intact();
});

test('no test, and a test that proves nothing, are sent back', async () => {
  const none = setup({ 'math.js': FIXED });
  expect((await prove(none.input)).verdict).toBe('no_tests');
  none.intact();
  const empty = setup({ 'math.js': FIXED, 'test/math.test.js': NEW.replace('assert.equal(add(2, 3), 5)', 'assert.equal(add(2, 0), 2)') });
  expect((await prove(empty.input)).verdict).toBe('unproven');
  empty.intact();
});

test('a trial script in the top folder is no test, and is out of the way while the tests run', async () => {
  const { input, intact } = setup({ 'math.js': FIXED, 'test_try.js': 'x' }, { aside: ['test_try.js'] });
  const seen: boolean[] = [];
  const run = input.run;
  input.run = (c, ms) => (seen.push(existsSync(join(input.root, 'test_try.js'))), run(c, ms));
  expect((await prove(input)).verdict).toBe('no_tests');
  expect(seen).not.toContain(true);
  intact();
});

test('a failure that does not repeat is not blamed on the change', async () => {
  const { input, intact } = setup({ 'math.js': FIXED, 'test/math.test.js': NEW });
  let n = 0;
  input.run = async (cmd) => {
    const bad = cmd.includes('unit') && ++n === 1;
    return { code: bad || /a - b/.test(readFileSync(join(input.root, 'math.js'), 'utf8')) && n > 2 ? 1 : 0, output: bad ? '✖ flaky (1ms)' : '', timedOut: false };
  };
  expect((await prove(input)).verdict).toBe('ok');
  intact();
});

test('files come back when a command throws or time runs out', async () => {
  const a = setup({ 'math.js': FIXED, 'test/math.test.js': NEW });
  let n = 0;
  a.input.run = async () => {
    if (++n > 2) throw new Error('boom');
    return { code: 1, output: '', timedOut: false };
  };
  await expect(prove(a.input)).rejects.toThrow('boom');
  a.intact();
  const b = setup({ 'math.js': FIXED, 'test/math.test.js': NEW });
  b.input.run = async () => ({ code: 124, output: '', timedOut: true });
  expect(await prove(b.input)).toMatchObject({ verdict: 'skipped', why: 'out of time', message: null });
  b.intact();
});

test('documentation, and a project without tests, are left alone', async () => {
  const doc = setup({ 'README.md': 'new' }, {}, { ...FILES, 'README.md': 'old' });
  expect((await prove(doc.input)).verdict).toBe('skipped');
  expect(doc.cmds).toEqual([]);
  const bare = setup({ 'a.js': '2' }, {}, { 'a.js': '1' });
  expect((await prove(bare.input)).message).toBeNull();
});

test('ANU_PROVE turns it on', () => {
  expect(proveFromEnv({ ANU_PROVE: '1' })).toBe(true);
  expect(proveFromEnv({})).toBe(false);
});

test('a run may not finish on a broken test: it is sent back once, then ends when repaired', async () => {
  const root = makeRepo(FILES);
  const dir = join(root, '.anu', 'runs', 'r1');
  const steps: [string, Record<string, unknown>][] = [
    ['write', { path: 'math.js', content: FIXED.replace('a * b', 'a + b') }],
    ['write', { path: 'test/math.test.js', content: NEW }],
    ['finish', { summary: 'done' }],
    ['write', { path: 'math.js', content: FIXED }],
    ['finish', { summary: 'done' }],
  ];
  const bodies: string[] = [];
  const profile = profileFor('qwen3.8-27b');
  const fetchFn = (async (_: string, init: RequestInit) => {
    bodies.push(String(init.body));
    const [name, args] = steps.shift()!;
    return new Response(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: `c${steps.length}`, function: { name, arguments: JSON.stringify(args) } }] } }], usage: {} }));
  }) as unknown as typeof fetch;
  const res = await runAgent(
    { root, llm: new OpenAIClient({ baseUrl: 'http://x/v1', profile, fetchFn }), profile, ledger: new Ledger(join(dir, 'ledger.jsonl')), asker: new HeadlessAsker(), window: 32768, sessionPath: join(dir, 'session.jsonl'), prove: true, lean: true, design: null, wallMs: 180_000, includeGlobal: false },
    'fix add',
  );
  expect(steps).toEqual([]);
  expect(res.summary).toContain('done');
  expect(bodies[3]).toContain('your change breaks these');
  expect(readFileSync(join(root, 'math.js'), 'utf8')).toBe(FIXED);
  const ledger = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"prove"'));
  expect(ledger.map((l) => /"verdict":"(\w+)"/.exec(l)?.[1])).toEqual(['broken', 'ok']);
}, 60_000);
