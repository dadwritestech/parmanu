import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import type { LLM } from '../../src/llm/types';
import { ChatRuntime } from '../../src/runtime/chat';
import { App } from '../../src/tui/app';
import { InlineRenderer } from '../../src/tui/render';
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

function setup(llm: LLM, term: FakeTerminal) {
  const root = makeRepo(fixtureFiles('js-add'));
  const env = { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0', ANU_QUIET_STARTUP: '1', ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-inl-')) };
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
  const app = new App(rt, term, {
    root,
    version: '0.1.0',
    env,
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    history: [],
    saveHistory: () => {},
    listModels: async () => [],
    inline: true,
  });
  return { app, rt };
}

const count = (hay: string, needle: string) => hay.split(needle).length - 1;

describe('inline mode', () => {
  test('InlineRenderer goes back over the last live area and writes frozen lines once', () => {
    const term = new FakeTerminal(20, 10);
    const r = new InlineRenderer(term);
    r.draw([], ['live 1', 'live 2']);
    r.draw(['old A'], ['live 3', 'live 4', 'live 5']);
    expect(term.screen().slice(0, 4)).toEqual(['old A', 'live 3', 'live 4', 'live 5']);
    r.draw(['old B'], ['live 6']);
    expect(term.screen().slice(0, 3)).toEqual(['old A', 'old B', 'live 6']);
    expect(count(term.written, 'old A')).toBe(1);
  });

  test('on a 10-line screen, a long answer scrolls into scrollback once and the box stays at the bottom', async () => {
    const term = new FakeTerminal(60, 10);
    const answer = Array.from({ length: 30 }, (_, i) => `line-${String(i + 1).padStart(2, '0')}`).join('\n\n');
    const { app, rt } = setup(new FakeLLM([say(answer), say('second answer')]), term);
    app.start();
    expect(term.written).not.toContain('\x1b[?1049h');
    term.send('write thirty lines\r');
    await until(() => !rt.busy && term.text().includes('line-30'));
    // Lines that left the live area were written exactly once, and sit in the terminal's scrollback.
    for (let i = 1; i <= 20; i++) expect(count(term.written, `line-${String(i).padStart(2, '0')}`)).toBe(1);
    expect(term.scrollback.join('\n')).toContain('line-01');
    expect(term.screen().at(-1)).toContain('fake-model');
    term.send('again\r');
    await until(() => !rt.busy && term.text().includes('second answer'));
    app.quit();
    // After quitting every line is in the history exactly once, in order, and no box or footer is left behind.
    const all = [...term.scrollback, ...term.screen()];
    const seen = all.filter((l) => /line-\d\d/.test(l)).map((l) => l.trim());
    expect(seen).toEqual(Array.from({ length: 30 }, (_, i) => `line-${String(i + 1).padStart(2, '0')}`));
    expect(all.filter((l) => l.includes('second answer'))).toHaveLength(1);
    expect(all.some((l) => l.includes('fake-model'))).toBe(false);
  });

  test('scroll keys do nothing inline; the terminal scrolls its own history', async () => {
    const term = new FakeTerminal(60, 10);
    const { app } = setup(new FakeLLM([]), term);
    app.start();
    app.render();
    const before = term.written.length;
    term.send('\x1b[5~');
    await Bun.sleep(40);
    expect(term.written.slice(before)).not.toContain('more lines');
    app.quit();
  });
});
