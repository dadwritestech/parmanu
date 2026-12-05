import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import type { LLM } from '../../src/llm/types';
import { Permissions } from '../../src/perm/policy';
import { ChatRuntime } from '../../src/runtime/chat';
import { App } from '../../src/tui/app';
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

function setup(llm: LLM, extra: Record<string, string> = {}) {
  const root = makeRepo(fixtureFiles('js-add'));
  const env: Record<string, string | undefined> = {
    ...DEFAULT_ENV,
    ANU_CTX: '32768',
    ANU_LIBINDEX: '0',
    ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-am-')),
    ...extra,
  };
  const rt = new ChatRuntime({
    root,
    env,
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => llm,
    ...(extra.PERMS ? { permissions: new Permissions({ allow: [], ask: [], deny: [], warnings: [] }, root) } : {}),
  });
  const term = new FakeTerminal(120, 24);
  const app = new App(rt, term, {
    root,
    version: '0.3.0',
    env,
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    history: [],
    saveHistory: () => {},
    listModels: async () => ['fake-model', 'other-model'],
    registry: () => ({ warnings: [], providers: { local: { baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', models: [] } } }),
  });
  app.start();
  return { app, term, rt };
}

describe('App models and thinking', () => {
  test('Alt+T cycles the thinking level and the footer shows it with the cost', async () => {
    const { app, term, rt } = setup(new FakeLLM([]));
    await until(() => term.text().includes('think medium') && term.text().includes('$0.00'));
    term.send('\x1bt');
    await until(() => term.text().includes('Thinking: high'));
    expect(rt.thinkingLevel()).toBe('high');
    await until(() => term.text().includes('think high'));
    app.quit();
  });

  test('Shift+Tab cycles the permission mode and the footer shows it; without permissions it says so', async () => {
    const { app, term, rt } = setup(new FakeLLM([]), { PERMS: '1' });
    term.send('\x1b[Z');
    await until(() => term.text().includes('Permission mode: default (ask before edits)'));
    term.send('\x1b[Z');
    term.send('\x1b[Z');
    await until(() => term.text().includes('Permission mode: plan'));
    expect(rt.permissionMode()).toBe('plan');
    await until(() => term.text().includes('⏸ plan mode  '));
    app.quit();
    const b = setup(new FakeLLM([]));
    b.term.send('\x1b[Z');
    await until(() => b.term.text().includes('Permission modes are off in this chat.'));
    b.app.quit();
  });

  test('Ctrl+L opens the model picker', async () => {
    const { app, term } = setup(new FakeLLM([]));
    term.send('\x0c');
    await until(() => term.text().includes('2) other-model'));
    term.send('2');
    await until(() => term.text().includes('Model: other-model'));
    app.quit();
  });

  test('Ctrl+P cycles the scoped models; without any it says how to set them', async () => {
    const a = setup(new FakeLLM([]), { ANU_SCOPED_MODELS: 'a,b' });
    a.term.send('\x10');
    await until(() => a.rt.state().model === 'a');
    a.term.send('\x10');
    await until(() => a.rt.state().model === 'b');
    a.term.send('\x10');
    await until(() => a.rt.state().model === 'a');
    a.app.quit();
    const b = setup(new FakeLLM([]));
    b.term.send('\x10');
    await until(() => b.term.text().includes('/scoped-models'));
    expect(b.rt.state().model).toBe('fake-model');
    b.app.quit();
  });

  test('a turn still runs and answers with the new pieces in place', async () => {
    const { app, term } = setup(new FakeLLM([say('all good')]));
    term.send('hello\r');
    await until(() => term.text().includes('all good'));
    app.quit();
  });
});
