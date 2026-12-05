import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type AgentDeps, runAgent } from '../../src/agent/agent';
import { HeadlessAsker } from '../../src/ask/asker';
import { Ledger } from '../../src/ledger/ledger';
import { profileFor } from '../../src/llm/profiles';
import type { LLM } from '../../src/llm/types';
import { FakeLLM, call, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

let runs = 0;

function deps(llm: LLM, only?: string[]): AgentDeps {
  const root = makeRepo(fixtureFiles('js-add'));
  const dir = join(root, '.anu', 'runs', `o${++runs}`);
  return {
    root,
    llm,
    profile: profileFor('fake-model'),
    asker: new HeadlessAsker(),
    ledger: new Ledger(join(dir, 'ledger.jsonl')),
    wallMs: 60_000,
    includeGlobal: false,
    window: 32768,
    sessionPath: join(dir, 'session.jsonl'),
    chat: true,
    loop: null,
    restart: null,
    design: null,
    ...(only ? { only } : {}),
  };
}

const names = (fake: FakeLLM) => fake.requests[0]!.tools!.map((t) => t.name);
const toolOut = (fake: FakeLLM, i: number) => fake.requests[i]!.messages.filter((m) => m.role === 'tool').at(-1)!.content;

describe('only', () => {
  test('a subagent sees and runs only its tools; finish stays; a call to another tool is refused', async () => {
    const fake = new FakeLLM([call('write', { path: 'new.js', content: 'x' }), say('ok')]);
    const d = deps(fake, ['read', 'grep']);
    await runAgent(d, 'look around');
    expect(names(fake)).toEqual(['read', 'grep', 'finish']);
    expect(toolOut(fake, 1)).toBe('This agent cannot use write. Its tools: read, grep, finish.');
    expect(existsSync(join(d.root, 'new.js'))).toBe(false);
  });

  test('bash brings set_check and baseline; without only every tool is offered', async () => {
    const a = new FakeLLM([say('ok')]);
    await runAgent(deps(a, ['bash']), 'x');
    expect(names(a)).toEqual(['bash', 'set_check', 'baseline', 'finish']);
    const b = new FakeLLM([say('ok')]);
    await runAgent(deps(b), 'x');
    expect(names(b)).toContain('write');
    expect(names(b)).toContain('note');
  });
});
