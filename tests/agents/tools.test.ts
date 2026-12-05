import { describe, expect, test } from 'bun:test';
import { BUILTIN_AGENTS } from '../../src/agents/defs';
import { type TaskRequest, type Todo, taskTool, todoLines, todoTool } from '../../src/agents/tools';
import type { ToolContext } from '../../src/tools/types';

const ctx = {} as ToolContext;

describe('todo_write', () => {
  test('sets the whole list and answers with it; the in-progress item shows its active form', async () => {
    let got: Todo[] = [];
    const tool = todoTool((t) => (got = t));
    const out = await tool.run(
      {
        todos: [
          { content: 'Read the code', status: 'completed' },
          { content: 'Run the tests', status: 'in_progress', activeForm: 'Running the tests' },
          { content: 'Fix the bug', status: 'pending', activeForm: ' ' },
        ],
      },
      ctx,
    );
    expect(got).toEqual([
      { content: 'Read the code', status: 'completed' },
      { content: 'Run the tests', status: 'in_progress', activeForm: 'Running the tests' },
      { content: 'Fix the bug', status: 'pending' },
    ]);
    expect(out).toBe('Todos updated (1/3 done):\n☑ Read the code\n◐ Running the tests\n☐ Fix the bug');
    expect(todoLines([{ content: 'Plan', status: 'in_progress' }])).toEqual(['◐ Plan']);
  });

  test('refuses a list it cannot read, and sets nothing', async () => {
    let calls = 0;
    const tool = todoTool(() => calls++);
    await expect(tool.run({ todos: 'x' }, ctx)).rejects.toThrow('todos must be an array');
    await expect(tool.run({ todos: [{ content: '', status: 'pending' }] }, ctx)).rejects.toThrow('todos[0] has no content');
    await expect(tool.run({ todos: [{ content: 'a', status: 'done' }] }, ctx)).rejects.toThrow('todos[0].status must be one of: pending, in_progress, completed');
    expect(calls).toBe(0);
  });
});

describe('task', () => {
  test('lists the agents; runs the one asked for, general-purpose by default; refuses an unknown one or no prompt', async () => {
    const seen: TaskRequest[] = [];
    const tool = taskTool(BUILTIN_AGENTS, async (r) => {
      seen.push(r);
      return `report from ${r.agent.name}`;
    });
    expect(tool.readOnly).toBe(true);
    expect(tool.schema.description).toContain('- explore: Fast, read-only search');
    expect(await tool.run({ description: 'Find the parser', prompt: 'Where is the parser?', subagent_type: 'explore' }, ctx)).toBe('report from explore');
    expect(await tool.run({ description: ' ', prompt: 'Do the thing in full', run_in_background: true }, ctx)).toBe('report from general-purpose');
    expect(seen.map((r) => [r.agent.name, r.description, r.background])).toEqual([
      ['explore', 'Find the parser', false],
      ['general-purpose', 'Do the thing in full', true],
    ]);
    await expect(tool.run({ description: 'x', prompt: 'y', subagent_type: 'nope' }, ctx)).rejects.toThrow('unknown agent "nope"; agents: general-purpose, explore');
    await expect(tool.run({ description: 'x', prompt: ' ' }, ctx)).rejects.toThrow('prompt is required');
  });
});
