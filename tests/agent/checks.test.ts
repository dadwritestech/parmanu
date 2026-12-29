import { expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAgent } from '../../src/agent/agent';
import { failingTests } from '../../src/agent/baseline';
import { checksFromEnv, type ChecksInput, failures, projectChecks, testSteps, typeSteps } from '../../src/agent/checks';
import { HeadlessAsker } from '../../src/ask/asker';
import { changedFiles } from '../../src/git/git';
import { Ledger } from '../../src/ledger/ledger';
import { OpenAIClient } from '../../src/llm/client';
import { profileFor } from '../../src/llm/profiles';
import { runShell, type ShellResult } from '../../src/tools/shell';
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
const res = (code: number, output = '', timedOut = false): ShellResult => ({ code, output, timedOut });

function setup(change: Record<string, string>, more: Partial<ChecksInput> = {}, files: Record<string, string> = FILES) {
  const root = makeRepo(files);
  for (const [f, s] of Object.entries(change)) writeFileSync(join(root, f), s);
  const cmds: string[] = [];
  const run = more.run ?? ((cmd: string, ms: number) => runShell(cmd, root, ms));
  const input: ChecksInput = {
    root, base: 'HEAD', aside: [], backup: join(root, '.git', 'checks-backup'), budgetMs: 60_000, original: new Map(), slow: new Set(), asked: new Set(),
    ...(more as object),
    run: (cmd, ms) => (cmds.push(cmd), run(cmd, ms)),
  };
  const intact = () => {
    for (const [f, s] of Object.entries(change)) expect(readFileSync(join(root, f), 'utf8')).toBe(s);
    expect(changedFiles(root, 'HEAD')).toEqual(Object.keys(change).sort());
    expect(existsSync(input.backup)).toBe(false);
  };
  return { input, cmds, intact };
}

test('failures the original code has too are not held against the change', async () => {
  const { input, intact } = setup({ 'math.js': FIXED });
  const r = await projectChecks(input);
  expect(r.broken).toBeNull();
  expect(r.notes).toHaveLength(2);
  intact();
});

test('a broken existing test is sent back by name, and only that one', async () => {
  const { input, intact } = setup({ 'math.js': FIXED.replace('a * b', 'a + b') });
  const r = await projectChecks(input);
  expect(r.broken).toContain('  multiplies');
  expect(r.broken).not.toContain('  old failure\n');
  expect(r.broken).not.toContain('npm run lint');
  intact();
});

test('trial files are out of the way while the checks run', async () => {
  const { input, intact } = setup({ 'math.js': FIXED, 'test_try.js': 'x' }, { aside: ['test_try.js'] });
  const seen: boolean[] = [];
  const run = input.run;
  input.run = (c, ms) => (seen.push(existsSync(join(input.root, 'test_try.js'))), run(c, ms));
  await projectChecks(input);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen).not.toContain(true);
  intact();
});

const PY = { 'pyproject.toml': '[tool.mypy]\nfiles = ["src"]\n', 'src/a.py': 'x = 1\n', 'tests/test_a.py': 'def test_a(): pass\n', 'tests/test_b.py': 'def test_b(): pass\n' };

test('new type errors are reported, and a slow test suite does not hide them', async () => {
  const { input, cmds, intact } = setup({ 'src/a.py': 'x = 2\n' }, {
    run: async (cmd) => {
      if (cmd.includes('pytest')) return res(124, '', true);
      if (cmd.includes('--version')) return res(0, 'mypy 2');
      const mine = readFileSync(join(input.root, 'src/a.py'), 'utf8').includes('2');
      return res(1, `src/a.py:${mine ? 9 : 1}: error: Old  [x]\n${mine ? 'src/a.py:4: error: New thing  [y]\nsrc/a.py:6: error: Old  [x]\n' : ''}`);
    },
  }, PY);
  const r = await projectChecks(input);
  expect(r.broken).toContain('src/a.py:4: error: New thing  [y]');
  expect(r.broken).toContain('some of its lines are old');
  expect(r.broken).toContain('src/a.py:4: error: New thing');
  expect(r.notes.join('\n')).toContain('ran out of time');
  expect(cmds.map((c) => (c.includes('pytest') ? 'pytest' : 'mypy'))).toEqual(['mypy', 'mypy', 'mypy', 'pytest']);
  intact();
});

test('pytest: only the failing files run again, and a new test file is not asked of the original code', async () => {
  const { input, cmds } = setup({ 'src/a.py': 'x = 2\n', 'tests/test_new.py': 'x\n' }, {
    run: async (cmd) => {
      if (cmd.includes('mypy')) return res(cmd.includes('--version') ? 1 : 0);
      const old = readFileSync(join(input.root, 'src/a.py'), 'utf8').includes('1');
      if (old) expect(existsSync(join(input.root, 'tests/test_new.py'))).toBe(false);
      return res(1, `FAILED tests/test_a.py::test_a - x\n${old ? '' : 'FAILED tests/test_new.py::test_n - x\n'}`);
    },
  }, PY);
  const r = await projectChecks(input);
  expect(r.notes[0]).toContain('mypy is not installed');
  expect(r.broken).toContain('  tests/test_new.py::test_n');
  expect(r.broken).not.toContain('  tests/test_a.py::test_a\n');
  const py = cmds.filter((c) => c.includes('pytest')).map((c) => c.replace(/.*errors ?/, ''));
  expect(py).toEqual(['', "'tests/test_a.py'", "'tests/test_a.py' 'tests/test_new.py'"]);
});

test('a failure that does not repeat is not blamed on the change', async () => {
  let n = 0;
  const { input } = setup({ 'math.js': FIXED }, {
    run: async (cmd) => (cmd.includes('unit') && ++n === 1 ? res(1, '✖ flaky (1ms)') : res(0)),
  });
  expect((await projectChecks(input)).broken).toBeNull();
  expect(n).toBe(3);
});

test('files come back when a command throws, and a suite that ate the time is not tried again', async () => {
  let n = 0;
  const a = setup({ 'math.js': FIXED }, {
    run: async () => {
      if (++n > 1) throw new Error('boom');
      return res(1);
    },
  });
  await expect(projectChecks(a.input)).rejects.toThrow('boom');
  a.intact();
  const b = setup({ 'src/a.py': 'x = 2\n' }, { budgetMs: 5_300, run: async (c) => (c.includes('pytest') ? (await Bun.sleep(2_800), res(124, '', true)) : res(0)) }, PY);
  await projectChecks(b.input);
  expect(b.input.slow.size).toBe(1);
  b.cmds.length = 0;
  expect((await projectChecks(b.input)).notes.at(-1)).toContain('takes too long');
  expect(b.cmds.some((c) => c.includes('pytest'))).toBe(false);
});

test('documentation alone runs nothing', async () => {
  const d = setup({ 'README.md': 'new' }, {}, { ...FILES, 'README.md': 'old' });
  expect(await projectChecks(d.input)).toEqual({ broken: null, notes: [], steps: [] });
  expect(d.cmds).toEqual([]);
});

test('npm test is run step by step', () => {
  const steps = (scripts: Record<string, string>) => testSteps(makeRepo({ 'package.json': JSON.stringify({ scripts }) })).map((s) => `${s.kind} ${s.cmd.replace(/PATH=\S+ /, '')}`);
  expect(steps({ test: 'npm run lint && npm run test:vi', lint: 'npm run lint:es && npm run lint:ts', 'lint:es': 'eslint .', 'lint:ts': 'tsc', 'test:vi': 'vitest run' })).toEqual([
    'lint npm run lint:es', 'lint npm run lint:ts', 'test npm run test:vi',
  ]);
  expect(steps({ test: 'npm run build && node x.js', build: 'a && b' })).toEqual(['build npm run build', 'test node x.js']);
  expect(steps({ test: 'tsc -p "a && b" && vp test --run' })).toEqual(['types tsc -p "a && b"', 'test vp test --run']);
  expect(steps({ test: 'cd x && node y.js' })).toEqual(['test npm test']);
  expect(steps({ test: 'a && b', pretest: 'c' })).toEqual(['test npm test']);
});

test('the type check is the one the project uses', () => {
  const t = (files: Record<string, string>, changed: string[]) => typeSteps(makeRepo({ 'a.txt': '', ...files }), changed).map((s) => s.cmd);
  const pkg = (scripts: Record<string, string>) => JSON.stringify({ scripts });
  expect(t({ 'package.json': pkg({ typecheck: 'tsc' }) }, ['src/a.ts'])).toEqual(['npm run typecheck']);
  expect(t({ 'package.json': pkg({ check: 'biome check' }) }, ['src/a.ts'])).toEqual([]);
  expect(t({ 'package.json': pkg({ check: 'pnpm -r check' }), 'packages/s/package.json': pkg({ check: 'tsc && x' }) }, ['packages/s/src/a.js'])).toEqual(["cd 'packages/s' && npm run check"]);
  expect(t({ 'tsconfig.json': '{}', 'node_modules/.bin/tsc': '' }, ['a.ts'])).toEqual(['node_modules/.bin/tsc --noEmit']);
  expect(t({ 'package.json': pkg({ typecheck: 'tsc' }) }, ['a.md'])).toEqual([]);
  expect(t({ '.pre-commit-config.yaml': '  - id: mypy\n    entry: mypy pkg tests\n' }, ['a.py'])).toEqual(['python -m mypy --no-incremental pkg tests']);
  expect(t({ 'tox.ini': 'deps =\n  mypy>=1\ncommands =\n  tests: pytest\n  mypy: mypy {posargs:src}\n  mypy: mypy t/a.pyi\n' }, ['a.py'])).toEqual(['python -m mypy --no-incremental src', 'python -m mypy --no-incremental t/a.pyi']);
  expect(t({ 'pyproject.toml': '[tool.mypy]\nstrict = true\nfiles = ["src"]\n\n[tool.x]\n' }, ['a.py'])).toEqual(['python -m mypy --no-incremental']);
  expect(t({ 'pyproject.toml': '[tool.mypy]\nstrict = true\n[tool.x]\nfiles = 1\n' }, ['a.py'])).toEqual([]);
  expect(t({ 'pyproject.toml': '[tool.x]\n' }, ['a.py'])).toEqual([]);
});

test('a test that hangs is named from the stack, since pytest never gets to its summary', () => {
  const stack = '..+++++ Timeout +++++\n  File "D:\\r\\src\\a.py", line 2, in run\n  File "D:\\r\\tests\\test_x.py", line 864, in test_hangs\n    with portal():\n  File "C:\\py\\threading.py", line 1, in join\n+++++ Timeout +++++\n';
  expect([...failures(stack, 'D:\\r')]).toEqual(['tests/test_x.py::test_hangs']);
  expect([...failures(stack.replaceAll('+++++ Timeout +++++', ''), 'D:\\r')]).toEqual([]);
});

test('names are read from every runner, type and lint errors without line numbers', () => {
  expect([...failingTests('\x1b[31m✖ adds two (1.5ms)\x1b[39m\n✖ 7 problems (6 errors, 1 warning)\nnot ok 3 - tap name # time=1\n FAIL  |main| a.test.ts > s > t\n  ● s › j\n--- FAIL: TestX (0.0s)\ntest a::b ... FAILED\nERROR tests/x.py\n')].sort()).toEqual(
    ['TestX', 'a::b', 'adds two', 's › j', 'tap name', 'tests/x.py', '|main| a.test.ts > s > t'].sort(),
  );
  expect([...failures('src/a.ts(3,4): error TS6133: unused\nC:\\r\\src\\b.ts\n  1:2  error  Mixed  rule/x\n  2:2  warning  no  y\n', 'C:\\r')]).toEqual(['src/a.ts: TS6133: unused', 'src/b.ts: Mixed  rule/x']);
  expect([...failures('a\\b.py:3: error: Name "x" already defined on line 12  [no-redef]\na\\b.py:3: note: hint\na\\b.py:4:1: error: No stubs for "y"  [import-untyped]\n')]).toEqual(['a/b.py: Name "x" already defined on line N [no-redef]']);
});

test('ANU_CHECKS turns it on', () => {
  expect(checksFromEnv({ ANU_CHECKS: '1' })).toBe(true);
  expect(checksFromEnv({})).toBe(false);
});

test('a run may not finish on a broken test: it is sent back, then ends when repaired', async () => {
  const root = makeRepo(FILES);
  const dir = join(root, '.anu', 'runs', 'r1');
  const steps: [string, Record<string, unknown>][] = [
    ['write', { path: 'math.js', content: FIXED.replace('a * b', 'a + b') }],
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
  await runAgent(
    { root, llm: new OpenAIClient({ baseUrl: 'http://x/v1', profile, fetchFn }), profile, ledger: new Ledger(join(dir, 'ledger.jsonl')), asker: new HeadlessAsker(), window: 32768, sessionPath: join(dir, 'session.jsonl'), checks: true, lean: true, design: null, wallMs: 180_000, includeGlobal: false },
    'fix add',
  );
  expect(steps).toEqual([]);
  expect(bodies[2]).toContain('These fail only with your change');
  expect(readFileSync(join(root, 'math.js'), 'utf8')).toBe(FIXED);
  const seen = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"checks"')).map((l) => JSON.parse(l).sent);
  expect(seen).toEqual([true, false]);
});

const EDITED = FILES['test/math.test.js'].replace('mul(2, 3), 6', 'mul(2, 3), 5');
const ADDS = FIXED.replace('a * b', 'a + b');

test('an existing test edited to fit broken code is caught, asked about once, then left to the reviewer', async () => {
  const { input, intact } = setup({ 'math.js': ADDS, 'test/math.test.js': EDITED, 'test/new.test.js': TEST("test('new', () => assert.equal(add(1, 1), 2));") });
  const r = await projectChecks(input);
  expect(r.broken).toContain('You changed existing tests (test/math.test.js)');
  expect(r.broken).toContain('  multiplies');
  expect(r.broken).not.toContain('  old failure');
  expect(r.broken).not.toContain('These fail only with your change');
  intact();
  const again = await projectChecks(input);
  expect(again.broken).toBeNull();
  expect(again.notes.join('\n')).toContain('edited FAIL in their original form');
  intact();
});

test('an edited test whose original still passes is no problem', async () => {
  const more = `${FILES['test/math.test.js']}test('adds', () => assert.equal(add(1, 2), 3));\n`;
  const { input, intact } = setup({ 'math.js': FIXED, 'test/math.test.js': more });
  const r = await projectChecks(input);
  expect(r.broken).toBeNull();
  expect(r.notes.join('\n')).toContain('nothing new fails');
  intact();
});

test('pytest runs only the edited test files in their original form', async () => {
  const { input, cmds, intact } = setup({ 'src/a.py': 'x = 2\n', 'tests/test_a.py': 'def test_a(): assert True\n' }, {
    run: async (cmd) => {
      if (!cmd.includes('pytest')) return res(cmd.includes('--version') ? 1 : 0);
      const [code, own] = ['src/a.py', 'tests/test_a.py'].map((f) => readFileSync(join(input.root, f), 'utf8'));
      return code!.includes('2') && own!.includes('pass') ? res(1, 'FAILED tests/test_a.py::test_a - x\n') : res(0);
    },
  }, PY);
  expect((await projectChecks(input)).broken).toContain('  tests/test_a.py::test_a');
  expect(cmds.filter((c) => c.includes('pytest')).map((c) => c.replace(/.*errors ?/, ''))).toEqual(['', "'tests/test_a.py'", "'tests/test_a.py'", "'tests/test_a.py'"]);
  intact();
});

test('near the end of its time a run gets every check and is told to finish, once', async () => {
  const root = makeRepo(FILES);
  const dir = join(root, '.anu', 'runs', 'r1');
  const wallMs = 180_000;
  const real = Date.now;
  let skip = 0;
  const steps: [string, Record<string, unknown>][] = [
    ['write', { path: 'math.js', content: ADDS }],
    ['write', { path: 'try_it.js', content: "import { add } from './math.js';\nconsole.log(add(1, 2));\n" }],
    ['bash', { cmd: 'node try_it.js' }],
    ['write', { path: 'math.js', content: FIXED }],
    ['finish', { summary: 'done' }],
  ];
  const bodies: string[] = [];
  const profile = profileFor('qwen3.8-27b');
  const fetchFn = (async (_: string, init: RequestInit) => {
    bodies.push(String(init.body));
    const [name, args] = steps.shift()!;
    if (name === 'bash') skip = wallMs * 0.8;
    return new Response(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: `c${steps.length}`, function: { name, arguments: JSON.stringify(args) } }] } }], usage: {} }));
  }) as unknown as typeof fetch;
  Date.now = () => real() + skip;
  try {
    await runAgent(
      { root, llm: new OpenAIClient({ baseUrl: 'http://x/v1', profile, fetchFn }), profile, ledger: new Ledger(join(dir, 'ledger.jsonl')), asker: new HeadlessAsker(), window: 32768, sessionPath: join(dir, 'session.jsonl'), checks: true, tidy: true, lean: true, design: null, wallMs, includeGlobal: false },
      'fix add',
    );
  } finally {
    Date.now = real;
  }
  expect(steps).toEqual([]);
  expect(bodies.map((b) => b.includes('Start nothing new'))).toEqual([false, false, false, true, true]);
  expect(bodies[3]).toContain('multiplies');
  expect(bodies[3]).toContain('try_it.js will be moved out');
  expect(bodies[4]!.split('Start nothing new')).toHaveLength(2);
  expect(existsSync(join(root, 'try_it.js'))).toBe(false);
});

test('mocha names are read, though each takes several lines', () => {
  const out = '\x1b[92m \x1b[0m\x1b[32m 9 passing\x1b[0m\n\x1b[31m  2 failing\x1b[0m\n\n\x1b[0m  1) no-this\n       valid\n         f = function () {};:\n\n      \x1b[31mAssertionError: a:\n\n  b\x1b[0m\n\x1b[0m  2) top level:\n\n      Error: x\n';
  expect([...failingTests(out)]).toEqual(['no-this > valid > f = function () {};', 'top level']);
  expect([...failingTests('  1) not a list:\n\n')]).toEqual([]);
});
