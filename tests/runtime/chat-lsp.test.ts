import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import { ChatRuntime } from '../../src/runtime/chat';
import { FakeLLM, call, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

const FAKE_SERVER = JSON.stringify({ js: [process.execPath, join(import.meta.dir, '..', 'lsp', 'fake-server.ts')] });

function runtime(fake: FakeLLM, env: Record<string, string> = {}) {
  const root = makeRepo(fixtureFiles('js-add'));
  const errs: string[] = [];
  const rt = new ChatRuntime({
    root,
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0', ANU_LSP_SERVERS: FAKE_SERVER, ...env },
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => fake,
    err: (s) => errs.push(s),
  });
  return { rt, errs };
}

const toolNames = (fake: FakeLLM) => fake.requests[0]!.tools!.map((t) => t.name);
const toolResults = (fake: FakeLLM, i: number) => fake.requests[i]!.messages.filter((m) => m.role === 'tool').map((m) => m.content);

describe('the lsp tool in the chat', () => {
  test('the chat offers it; ANU_LSP=0 leaves it out', async () => {
    const a = new FakeLLM([say('hi')]);
    const one = runtime(a);
    await one.rt.prompt('hi');
    expect(toolNames(a)).toContain('lsp');
    one.rt.close();
    const b = new FakeLLM([say('hi')]);
    const two = runtime(b, { ANU_LSP: '0' });
    await two.rt.prompt('hi');
    expect(toolNames(b)).not.toContain('lsp');
    two.rt.close();
  });

  test('a call reaches the language server for the file', async () => {
    const fake = new FakeLLM([call('lsp', { op: 'definition', path: 'math.js', line: 1, symbol: 'add' }), say('found it')]);
    const { rt } = runtime(fake);
    expect((await rt.prompt('where is add?'))?.summary).toBe('found it');
    expect(toolResults(fake, 1)).toEqual(['math.js:1:3: export function add(a, b) {']);
    rt.close();
  });

  test('ANU_LSP_DIAGNOSTICS=1 adds the errors an edit leaves to its result', async () => {
    const fake = new FakeLLM([call('edit', { path: 'math.js', old: 'return a - b;', new: 'return BAD;' }), say('edited')]);
    const { rt } = runtime(fake, { ANU_LSP_DIAGNOSTICS: '1' });
    await rt.prompt('break add');
    expect(toolResults(fake, 1)[0]).toContain('edited math.js\n\nThe language server reports 1 error in math.js now:\nmath.js:2:10: error: BAD is not allowed [fake]');
    rt.close();
  });

  test('a bad ANU_LSP_SERVERS is reported and the defaults are used', () => {
    const { rt, errs } = runtime(new FakeLLM([]), { ANU_LSP_SERVERS: '{oops' });
    expect(errs[0]).toStartWith('ANU_LSP_SERVERS is not valid JSON');
    expect(errs[0]).toEndWith('; using the default language servers');
    rt.close();
  });
});
