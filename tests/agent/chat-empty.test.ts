import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { type AgentDeps, runAgent } from '../../src/agent/agent';
import { HeadlessAsker } from '../../src/ask/asker';
import { Ledger } from '../../src/ledger/ledger';
import { profileFor } from '../../src/llm/profiles';
import type { LLM } from '../../src/llm/types';
import { FakeLLM, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

let runs = 0;

function deps(llm: LLM): AgentDeps {
  const root = makeRepo(fixtureFiles('js-add'));
  const dir = join(root, '.anu', 'runs', `e${++runs}`);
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
  };
}

describe('chat: a reply with no text', () => {
  test('gets one nudge, and the answer that follows is the summary', async () => {
    const fake = new FakeLLM([say(''), say('the answer')]);
    const res = await runAgent(deps(fake), 'what is in math.js?');
    expect(res.summary).toBe('the answer');
    expect(fake.requests[1]!.messages.some((m) => m.role === 'user' && m.content.includes('Your reply had no text'))).toBe(true);
  });

  test('two empty replies in a row still end the turn', async () => {
    const fake = new FakeLLM([say(''), say('')]);
    const res = await runAgent(deps(fake), 'hi');
    expect(res.summary).toBe('done');
    expect(fake.remaining).toBe(0);
  });
});
