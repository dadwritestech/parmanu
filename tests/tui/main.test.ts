import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../src/cli';
import { Session } from '../../src/agent/session';
import { FakeLLM, say } from '../helpers/fake-llm';
import { FakeTerminal } from '../helpers/fake-term';
import { fixtureFiles, makeRepo } from '../helpers/repo';

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await Bun.sleep(5);
  }
}

function io(root: string, term: FakeTerminal, isTTY: boolean) {
  const out: string[] = [];
  const err: string[] = [];
  const home = mkdtempSync(join(tmpdir(), 'parmanu-home-'));
  return {
    out,
    err,
    io: {
      out: (s: string) => out.push(s),
      err: (s: string) => err.push(s),
      env: { ANU_HOME: home, CLAUDE_CONFIG_DIR: join(home, 'claude'), ANU_MODEL: 'fake-model', ANU_CTX: '32768', ANU_LIBINDEX: '0' },
      cwd: root,
      isTTY,
      terminal: term,
      makeLLM: () => new FakeLLM([say('Hi. add() subtracts.')]),
    },
  };
}

describe('parmanu chat', () => {
  test('in a terminal, parmanu "<message>" opens the chat, sends it, and prints the answer after quitting', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    const term = new FakeTerminal(80, 24);
    const t = io(root, term, true);
    const code = main(['what', 'does', 'add', 'do?'], t.io);
    await until(() => term.text().includes('add() subtracts.'));
    expect(term.text()).toContain('> what does add do?');
    term.send('\x04');
    expect(await code).toBe(0);
    expect(term.started).toBe(false);
    expect(t.out[0]).toBe('Hi. add() subtracts.');
    expect(t.out[1]).toMatch(/^Session: \S+/);
  });

  test('without a terminal, a bare word is still an unknown command', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    const t = io(root, new FakeTerminal(), false);
    expect(await main(['hello'], t.io)).toBe(1);
    expect(t.err[0]).toContain('unknown command: hello');
  });

  test('the chat needs a model', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    const t = io(root, new FakeTerminal(), true);
    delete (t.io.env as Record<string, string | undefined>).ANU_MODEL;
    expect(await main([], t.io)).toBe(1);
    expect(t.err[0]).toContain('no model');
  });
});

describe('parmanu chat flags', () => {
  test('quitting before any message is sent prints no session to continue', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    const term = new FakeTerminal(80, 24);
    const t = io(root, term, true);
    const code = main([], t.io);
    await until(() => term.started);
    term.send('\x04');
    expect(await code).toBe(0);
    expect(t.out.join('\n')).not.toContain('Session:');
  });

  test('-c with no earlier session exits 1', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    const t = io(root, new FakeTerminal(), true);
    expect(await main(['-c'], t.io)).toBe(1);
    expect(t.err[0]).toContain('no earlier session');
  });

  test('-c opens the newest session of this repo', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    const dir = join(root, '.anu', 'runs', '20261101T000000-aaaa');
    new Session(join(dir, 'session.jsonl')).start({ task: 'what does add do', model: 'fake-model', base: 'b', window: 32768 }, [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'what does add do' },
    ]);
    const term = new FakeTerminal(80, 24);
    const t = io(root, term, true);
    const code = main(['-c'], t.io);
    await until(() => term.started);
    term.send('\x04');
    expect(await code).toBe(0);
    expect(t.out.join('\n')).toContain('Session: 20261101T000000-aaaa');
  });

  test('--no-session opens and quits, and leaves no run dir behind', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    const term = new FakeTerminal(80, 24);
    const t = io(root, term, true);
    const code = main(['--no-session'], t.io);
    await until(() => term.started);
    term.send('\x04');
    expect(await code).toBe(0);
    expect(existsSync(join(root, '.anu', 'runs'))).toBe(false);
  });
});

describe('parmanu chat extensions', () => {
  test('--extension loads a file: its command runs, and /hooks lists it', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    const file = join(mkdtempSync(join(tmpdir(), 'parmanu-ext-')), 'greet.ts');
    writeFileSync(file, `export default function (parmanu) {
  parmanu.registerCommand('greet', { description: 'say hi', run: (arg) => parmanu.notify('hi ' + arg) });
}`);
    const term = new FakeTerminal(100, 30);
    const t = io(root, term, true);
    const code = main(['-e', file], t.io);
    await until(() => term.started);
    term.send('/greet bob\r');
    await until(() => term.text().includes('hi bob'));
    term.send('/hooks\r');
    await until(() => term.text().includes('/greet  say hi  (greet)'));
    term.send('\x04');
    expect(await code).toBe(0);
  });
});

describe('parmanu chat permissions', () => {
  test('an untrusted project gives only deny and ask rules; --permission-mode sets the mode; a bad mode exits 1', async () => {
    const root = makeRepo(fixtureFiles('js-add'));
    mkdirSync(join(root, '.claude'), { recursive: true });
    writeFileSync(
      join(root, '.claude', 'settings.json'),
      JSON.stringify({ permissions: { allow: ['Bash'], deny: ['Bash(rm *)'], defaultMode: 'bypassPermissions' } }),
    );
    const term = new FakeTerminal(200, 30);
    const t = io(root, term, true);
    const code = main(['--permission-mode', 'plan'], t.io);
    await until(() => term.text().includes('⏸ plan mode'));
    term.send('/permissions\r');
    await until(() => term.text().includes('Bash(rm *)'));
    expect(term.text()).toContain('allow: none');
    expect(term.text()).toContain('skipped until you trust this project');
    term.send('\x04');
    expect(await code).toBe(0);
    const bad = io(root, new FakeTerminal(), true);
    expect(await main(['--permission-mode', 'yolo'], bad.io)).toBe(1);
    expect(bad.err.join('\n')).toContain('--permission-mode must be one of: auto, default, acceptEdits, plan, bypassPermissions');
  });
});
