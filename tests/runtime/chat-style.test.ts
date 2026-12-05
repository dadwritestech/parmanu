import { describe, expect, test } from 'bun:test';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import { BUILTIN_STYLES } from '../../src/resources/styles';
import { ChatRuntime } from '../../src/runtime/chat';
import { FakeLLM, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

function runtime(fake: FakeLLM, env: Record<string, string> = {}) {
  return new ChatRuntime({
    root: makeRepo(fixtureFiles('js-add')),
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0', ...env },
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => fake,
  });
}

const system = (fake: FakeLLM, i: number) => fake.requests[i]!.messages.find((m) => m.role === 'system')!.content;

describe('output style in the chat', () => {
  test('ANU_OUTPUT_STYLE adds the style to the system prompt; default leaves it out', async () => {
    const fake = new FakeLLM([say('one'), say('two')]);
    const rt = runtime(fake, { ANU_OUTPUT_STYLE: 'explanatory' });
    expect(rt.outputStyle()).toBe('explanatory');
    await rt.prompt('hi');
    expect(system(fake, 0)).toContain('# Output style: explanatory');
    rt.setOutputStyle(BUILTIN_STYLES[0]);
    expect(rt.outputStyle()).toBe('default');
    rt.newSession();
    await rt.prompt('hi again');
    expect(system(fake, 1)).not.toContain('# Output style');
  });

  test('an unknown style name is ignored', () => {
    expect(runtime(new FakeLLM([]), { ANU_OUTPUT_STYLE: 'nope' }).outputStyle()).toBe('default');
  });
});
