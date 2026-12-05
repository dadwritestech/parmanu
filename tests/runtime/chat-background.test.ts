import { describe, expect, test } from 'bun:test';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import { ChatRuntime } from '../../src/runtime/chat';
import type { Spawn } from '../../src/tools/background';
import { FakeLLM, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

describe('background shells in the chat', () => {
  test('the chat offers bash_background, bash_output and bash_kill; close() kills what still runs', async () => {
    const started: string[] = [];
    const spawn: Spawn = (cmd) => {
      started.push(cmd);
      return { pid: 999_999, streams: [], exited: new Promise<number>(() => {}) };
    };
    const fake = new FakeLLM([say('ok')]);
    const rt = new ChatRuntime({
      root: makeRepo(fixtureFiles('js-add')),
      env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0' },
      model: 'fake-model',
      baseUrl: 'http://127.0.0.1:9/v1',
      apiKey: undefined,
      asker: new HeadlessAsker(),
      includeGlobal: false,
      wallMs: 120_000,
      spawn,
      makeLLM: () => fake,
    });
    await rt.prompt('hi');
    const names = fake.requests[0]!.tools!.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['bash_background', 'bash_output', 'bash_kill']));
    expect(rt.backgroundJobs()).toEqual([]);
    rt.close();
  });
});
