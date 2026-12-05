import { ToolError, type Tool } from '../tools/types';
import type { AgentDef } from './defs';

export type TodoStatus = 'pending' | 'in_progress' | 'completed';

export interface Todo {
  content: string;
  status: TodoStatus;
  /** "Running the tests": shown while the item is in progress. */
  activeForm?: string;
}

const STATUSES: TodoStatus[] = ['pending', 'in_progress', 'completed'];
const MARK: Record<TodoStatus, string> = { pending: '☐', in_progress: '◐', completed: '☑' };

/** The model's todos argument, checked; throws a ToolError the model can act on. */
export function parseTodos(v: unknown): Todo[] {
  if (!Array.isArray(v)) throw new ToolError('todos must be an array of {content, status}');
  return v.map((t, i) => {
    const o = (t ?? {}) as Record<string, unknown>;
    const content = typeof o.content === 'string' ? o.content.trim() : '';
    if (!content) throw new ToolError(`todos[${i}] has no content`);
    const status = o.status as TodoStatus;
    if (!STATUSES.includes(status)) throw new ToolError(`todos[${i}].status must be one of: ${STATUSES.join(', ')}`);
    const activeForm = typeof o.activeForm === 'string' && o.activeForm.trim() ? o.activeForm.trim() : undefined;
    return { content, status, ...(activeForm ? { activeForm } : {}) };
  });
}

/** One line per item: "☑ done", "◐ Running the tests" (the active form while in progress), "☐ next". */
export function todoLines(todos: Todo[]): string[] {
  return todos.map((t) => `${MARK[t.status]} ${t.status === 'in_progress' ? (t.activeForm ?? t.content) : t.content}`);
}

/** todo_write: the model keeps a task list the user sees; each call sends the whole list. */
export function todoTool(set: (todos: Todo[]) => void): Tool {
  return {
    readOnly: true,
    schema: {
      name: 'todo_write',
      description:
        'Keep a task list for work with three or more steps; the user sees it. Send the whole list each time. Mark one item in_progress before you start it and completed as soon as it is done. Skip it for small tasks.',
      parameters: {
        type: 'object',
        properties: {
          todos: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', description: 'The step, as an instruction: "Run the tests".' },
                status: { type: 'string', enum: STATUSES },
                activeForm: { type: 'string', description: 'The step while it runs: "Running the tests".' },
              },
              required: ['content', 'status'],
            },
          },
        },
        required: ['todos'],
      },
    },
    async run(args) {
      const todos = parseTodos(args.todos);
      set(todos);
      const done = todos.filter((t) => t.status === 'completed').length;
      return [`Todos updated (${done}/${todos.length} done):`, ...todoLines(todos)].join('\n');
    },
  };
}

export interface TaskRequest {
  agent: AgentDef;
  /** A few words: shown to the user. */
  description: string;
  /** Everything the subagent needs: it does not see this conversation. */
  prompt: string;
  background: boolean;
}

/**
 * task: hands a job to a subagent with its own context window. The runner does the work and returns the text the
 * model gets back: the subagent's report, or (in the background) that it started.
 */
export function taskTool(agents: AgentDef[], run: (r: TaskRequest) => Promise<string>): Tool {
  const names = agents.map((a) => a.name);
  return {
    // The subagent's own tool calls are each checked (permissions, hooks), so starting one changes nothing by itself.
    readOnly: true,
    schema: {
      name: 'task',
      description: [
        'Hand a self-contained job to a subagent. It works in its own context window and returns one report, so searches and',
        'side work do not fill this conversation. It does not see this conversation: put everything it needs in prompt.',
        'Start several at once for independent jobs. run_in_background returns at once; the report arrives in a later message.',
        'Agents:',
        ...agents.map((a) => `- ${a.name}: ${a.description}`),
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          description: { type: 'string', description: 'What the job is, in 3 to 5 words.' },
          prompt: { type: 'string', description: 'The job in full: the goal, what is known, and what to report back.' },
          subagent_type: { type: 'string', enum: names, description: 'The agent to use; default general-purpose.' },
          run_in_background: { type: 'boolean' },
        },
        required: ['description', 'prompt'],
      },
    },
    async run(args) {
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (!prompt) throw new ToolError('prompt is required: the whole job, since the subagent does not see this conversation');
      const want = typeof args.subagent_type === 'string' && args.subagent_type ? args.subagent_type : 'general-purpose';
      const agent = agents.find((a) => a.name === want);
      if (!agent) throw new ToolError(`unknown agent "${want}"; agents: ${names.join(', ')}`);
      const description = typeof args.description === 'string' && args.description.trim() ? args.description.trim() : prompt.slice(0, 40);
      return run({ agent, description, prompt, background: args.run_in_background === true });
    },
  };
}
