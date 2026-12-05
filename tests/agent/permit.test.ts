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

function deps(llm: LLM, permit: AgentDeps['permit']): AgentDeps {
  const root = makeRepo(fixtureFiles('js-add'));
  const dir = join(root, '.anu', 'runs', `p${++runs}`);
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
    permit,
  };
}

const toolOut = (fake: FakeLLM, i: number) => fake.requests[i]!.messages.filter((m) => m.role === 'tool').at(-1)!.content;

describe('permit', () => {
  test('a refused call does not run; the reason goes back to the model', async () => {
    const fake = new FakeLLM([call('write', { path: 'new.js', content: 'x' }), say('ok')]);
    const seen: string[] = [];
    const d = deps(fake, async (name, args, readOnly) => {
      seen.push(`${name}:${String(args.path)}:${readOnly}`);
      return 'Not allowed: ask first.';
    });
    await runAgent(d, 'write new.js');
    expect(seen).toEqual(['write:new.js:false']);
    expect(toolOut(fake, 1)).toContain('Not allowed: ask first.');
    expect(existsSync(join(d.root, 'new.js'))).toBe(false);
  });

  test('read-only tools are marked so; null lets the call run', async () => {
    const fake = new FakeLLM([call('read', { path: 'math.js' }), say('ok')]);
    const seen: boolean[] = [];
    await runAgent(
      deps(fake, async (_n, _a, readOnly) => {
        seen.push(readOnly);
        return null;
      }),
      'read math.js',
    );
    expect(seen).toEqual([true]);
    expect(toolOut(fake, 1)).toContain('return a - b');
  });

  test('set_check asks too, as a command', async () => {
    const fake = new FakeLLM([call('set_check', { cmd: 'node test.js' }), say('ok')]);
    const seen: string[] = [];
    await runAgent(
      deps(fake, async (name, args, readOnly) => {
        seen.push(`${name}:${String(args.cmd)}:${readOnly}`);
        return 'no checks';
      }),
      'check it',
    );
    expect(seen).toEqual(['set_check:node test.js:false']);
    expect(toolOut(fake, 1)).toContain('no checks');
  });
});
