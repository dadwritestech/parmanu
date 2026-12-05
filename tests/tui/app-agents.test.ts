import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import { ChatRuntime } from '../../src/runtime/chat';
import { App } from '../../src/tui/app';
import { setPalette } from '../../src/tui/style';
import { LIGHT } from '../../src/tui/theme';
import { FakeLLM, call, say } from '../helpers/fake-llm';
import { FakeTerminal } from '../helpers/fake-term';
import { fixtureFiles, makeRepo } from '../helpers/repo';

afterEach(() => setPalette(LIGHT));

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await Bun.sleep(5);
  }
}

function setup(llm: FakeLLM) {
  const root = makeRepo(fixtureFiles('js-add'));
  const env = { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0', ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-appa-')) };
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
  });
  const term = new FakeTerminal(100, 30);
  const app = new App(rt, term, {
    root,
    version: '0.1.0',
    env,
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    history: [],
    saveHistory: () => {},
    listModels: async () => [],
  });
  return { app, term, rt };
}

describe('App: todos and subagents', () => {
  test('the task list shows above the box; a subagent shows as a note; /agents lists agents and runs', async () => {
    // One model for both: the main chat and the foreground subagent take turns.
    const fake = new FakeLLM([
      call('todo_write', {
        todos: [
          { content: 'Find add', status: 'in_progress', activeForm: 'Finding add' },
          { content: 'Fix add', status: 'pending' },
        ],
      }),
      call('task', { description: 'Find add', prompt: 'Where is add?', subagent_type: 'explore' }),
      say('add is in math.js'),
      say('all done'),
    ]);
    const { app, term, rt } = setup(fake);
    app.start();
    term.send('fix add\r');
    await until(() => !rt.busy && term.text().includes('all done'));
    const text = term.text();
    expect(text).toContain('◐ Finding add');
    expect(text).toContain('☐ Fix add');
    expect(text).toContain('▸ explore agent: Find add');
    expect(text).toMatch(/✓ explore agent: Find add finished \(\d+s\)/);
    term.send('/agents\r');
    await until(() => term.text().includes('Started in this chat:'));
    expect(term.text()).toContain('explore-1  done');
    expect(term.text()).toContain('general-purpose  Research');
    term.send('/agents stop nope-9\r');
    await until(() => term.text().includes('No running agent nope-9.'));
    app.quit();
  });
});
