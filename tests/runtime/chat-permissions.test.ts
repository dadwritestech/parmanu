import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { HeadlessAsker, type ToolAnswer, type ToolRequest } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import type { LLM } from '../../src/llm/types';
import type { PlanAnswer } from '../../src/perm/plan-tool';
import { type Mode, Permissions, PLAN_BLOCKED } from '../../src/perm/policy';
import { type ChatEvent, ChatRuntime } from '../../src/runtime/chat';
import { FakeLLM, call, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

/** Answers permission questions from a script and records them. */
class ScriptAsker extends HeadlessAsker {
  tools: ToolRequest[] = [];
  plans: string[] = [];
  constructor(
    private toolAnswers: ToolAnswer[] = [],
    private planAnswers: PlanAnswer[] = [],
  ) {
    super();
  }
  async approveTool(r: ToolRequest): Promise<ToolAnswer> {
    this.tools.push(r);
    return this.toolAnswers.shift() ?? 'yes';
  }
  async approvePlan(plan: string, back: Mode): Promise<PlanAnswer> {
    this.plans.push(`${back}: ${plan}`);
    return this.planAnswers.shift() ?? { go: back };
  }
}

function runtime(llm: LLM, asker: HeadlessAsker, mode?: Mode) {
  const root = makeRepo(fixtureFiles('js-add'));
  const permissions = new Permissions({ allow: [], ask: [], deny: [], warnings: [] }, root, mode);
  const rt = new ChatRuntime({
    root,
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0' },
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker,
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => llm,
    ...(mode ? { permissions } : {}),
  });
  const modes: Mode[] = [];
  rt.subscribe((e: ChatEvent) => {
    if (e.t === 'mode') modes.push(e.mode);
  });
  return { rt, root, permissions, modes };
}

const toolOut = (fake: FakeLLM, i: number) => fake.requests[i]!.messages.filter((m) => m.role === 'tool').at(-1)!.content;
const toolNames = (fake: FakeLLM) => fake.requests[0]!.tools!.map((t) => t.name);

describe('chat permissions', () => {
  test('default mode asks before an edit; a refusal with text goes back to the model and nothing is written', async () => {
    const fake = new FakeLLM([call('write', { path: 'new.js', content: 'x' }), say('ok')]);
    const asker = new ScriptAsker([{ no: 'put it in math.js' }]);
    const { rt, root } = runtime(fake, asker, 'default');
    await rt.prompt('write new.js');
    expect(asker.tools).toEqual([{ tool: 'Edit', detail: 'new.js', always: "don't ask again: accept edits" }]);
    expect(toolOut(fake, 1)).toContain('put it in math.js');
    expect(existsSync(join(root, 'new.js'))).toBe(false);
  });

  test('"always" on a command adds a rule for it; "always" on an edit switches to acceptEdits', async () => {
    const fake = new FakeLLM([call('bash', { cmd: 'node -v' }), call('bash', { cmd: 'node -v' }), call('write', { path: 'n.js', content: 'x' }), say('ok')]);
    const asker = new ScriptAsker(['always', 'always']);
    const { rt, permissions, modes } = runtime(fake, asker, 'default');
    await rt.prompt('go');
    expect(asker.tools.map((t) => t.tool)).toEqual(['Bash', 'Edit']);
    expect(asker.tools[0]!.always).toBe("don't ask again for Bash(node -v)");
    expect(permissions.rules().allow.map((r) => r.text)).toEqual(['Bash(node -v)']);
    expect(permissions.mode).toBe('acceptEdits');
    expect(modes).toEqual(['acceptEdits']);
  });

  test('plan mode: a reminder goes with the message, edits are refused, exit_plan_mode asks for approval', async () => {
    const fake = new FakeLLM([call('write', { path: 'n.js', content: 'x' }), call('exit_plan_mode', { plan: 'edit n.js' }), say('ok')]);
    const asker = new ScriptAsker([], [{ go: 'acceptEdits' }]);
    const { rt, permissions, modes } = runtime(fake, asker, 'plan');
    await rt.prompt('add n.js');
    expect(toolNames(fake)).toContain('exit_plan_mode');
    expect(JSON.stringify(fake.requests[0]!.messages)).toContain('Plan mode is on');
    expect(toolOut(fake, 1)).toContain(PLAN_BLOCKED);
    expect(asker.plans).toEqual(['auto: edit n.js']);
    expect(toolOut(fake, 2)).toContain('approved');
    expect(permissions.mode).toBe('acceptEdits');
    expect(modes).toEqual(['acceptEdits']);
  });

  test('setMode and cycleMode announce the mode; without permissions there is no plan tool and nothing asks', async () => {
    const { rt, modes } = runtime(new FakeLLM([]), new ScriptAsker(), 'auto');
    expect(rt.cycleMode()).toBe('default');
    rt.setMode('plan');
    expect(modes).toEqual(['default', 'plan']);
    expect(rt.permissionMode()).toBe('plan');
    const fake = new FakeLLM([call('write', { path: 'n.js', content: 'x' }), say('ok')]);
    const asker = new ScriptAsker();
    const plain = runtime(fake, asker);
    await plain.rt.prompt('go');
    expect(toolNames(fake)).not.toContain('exit_plan_mode');
    expect(asker.tools).toEqual([]);
    expect(plain.rt.cycleMode()).toBeNull();
    expect(plain.rt.permissionMode()).toBeUndefined();
  });
});
