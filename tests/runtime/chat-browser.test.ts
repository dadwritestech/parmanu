import { describe, expect, test } from 'bun:test';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import { ChatRuntime } from '../../src/runtime/chat';
import { FakeLLM, call, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

function runtime(fake: FakeLLM, env: Record<string, string> = {}) {
  return new ChatRuntime({
    root: makeRepo(fixtureFiles('js-add')),
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0', ANU_LSP: '0', ...env },
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => fake,
  });
}

const toolNames = (fake: FakeLLM) => fake.requests[0]!.tools!.map((t) => t.name);

describe('the browser tool in the chat', () => {
  test('the chat offers it; ANU_BROWSER_TOOL=0 leaves it out', async () => {
    const a = new FakeLLM([say('hi')]);
    const one = runtime(a);
    await one.prompt('hi');
    expect(toolNames(a)).toContain('browser');
    one.close();
    const b = new FakeLLM([say('hi')]);
    const two = runtime(b, { ANU_BROWSER_TOOL: '0' });
    await two.prompt('hi');
    expect(toolNames(b)).not.toContain('browser');
    two.close();
  });

  test('the browser starts on first use; a ANU_BROWSER that does not exist is the result', async () => {
    const fake = new FakeLLM([call('browser', { op: 'open', url: 'https://example.com/' }), say('no browser')]);
    const rt = runtime(fake, { ANU_BROWSER: '/no/such/chrome' });
    await rt.prompt('open example.com');
    const results = fake.requests[1]!.messages.filter((m) => m.role === 'tool').map((m) => m.content);
    expect(results[0]).toContain('ANU_BROWSER is /no/such/chrome, which does not exist');
    rt.close();
  });
});
