import { describe, expect, test } from 'bun:test';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import type { Resources } from '../../src/resources/load';
import { type ChatEvent, ChatRuntime } from '../../src/runtime/chat';
import { FakeLLM, call, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

const RES: Resources = {
  skills: [{ name: 'tidy', description: 'Tidy the code', path: '/x/tidy/SKILL.md', body: 'Remove dead code.' }],
  prompts: [],
  systemAppend: 'Answer briefly.',
  contextFiles: true,
  warnings: [],
  untrusted: [],
};

function runtime(fake: FakeLLM, resources?: Resources) {
  const rt = new ChatRuntime({
    root: makeRepo(fixtureFiles('js-add')),
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0' },
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => fake,
    resources,
  });
  const events: ChatEvent[] = [];
  rt.subscribe((e) => events.push(e));
  return { rt, events };
}

describe('ChatRuntime resources', () => {
  test('the docs and skill tools are offered and run; the system prompt gets the append and the skills', async () => {
    const fake = new FakeLLM([call('skill', { name: 'tidy' }), call('docs', {}), say('ok')]);
    const { rt } = runtime(fake, RES);
    expect((await rt.prompt('tidy up'))?.summary).toBe('ok');
    const names = fake.requests[0].tools!.map((t) => t.name);
    expect(names.filter((n) => ['docs', 'skill', 'todo_write', 'task'].includes(n))).toEqual(['docs', 'skill', 'todo_write', 'task']);
    const sys = fake.requests[0].messages[0].content;
    expect(sys).toContain('\n\nAnswer briefly.\n\n# Skills\n');
    expect(sys).toContain('- tidy: Tidy the code');
    expect(fake.requests[1].messages.some((m) => m.role === 'tool' && m.content.includes('Remove dead code.'))).toBe(true);
    expect(fake.requests[2].messages.some((m) => m.role === 'tool' && m.content.includes('Topics: quickstart, settings'))).toBe(true);
  });

  test('without resources the chat offers neither tool', async () => {
    const fake = new FakeLLM([say('ok')]);
    const { rt } = runtime(fake);
    await rt.prompt('hi');
    const names = fake.requests[0].tools!.map((t) => t.name);
    expect(names).not.toContain('docs');
    expect(names).not.toContain('skill');
  });

  test('prompt(text, shown): the model gets text, the transcript shows what was typed', async () => {
    const fake = new FakeLLM([say('ok')]);
    const { rt, events } = runtime(fake);
    await rt.prompt('Review math.js carefully.', '/review math.js');
    expect(events.filter((e) => e.t === 'user').map((e) => (e as { text: string }).text)).toEqual(['/review math.js']);
    expect(fake.requests[0].messages[1].content).toContain('Review math.js carefully.');
    expect(rt.turnList().map((t) => t.text)).toEqual(['/review math.js']);
  });
});
