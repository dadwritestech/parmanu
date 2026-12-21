import { toStrArr } from '../util';
import { ToolError, type Tool } from './types';

export const askUserTool: Tool = {
  readOnly: true,
  schema: {
    name: 'ask_user',
    description: 'Ask the human a question when something is unclear or you are stuck. Offer options when you can.',
    parameters: {
      type: 'object',
      properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } },
      required: ['question'],
    },
  },
  async run(args, ctx) {
    const question = typeof args.question === 'string' ? args.question : '';
    if (!question) throw new ToolError('question is required');
    const options = toStrArr(args.options);
    const a = await ctx.ask({
      kind: 'model_asked',
      summary: question,
      tried: [],
      options,
      default: options[0] ?? 'Use your best judgment and note the assumption',
    });
    return a.auto ? a.text : `The user answered: ${a.text}`;
  },
};

export const noteTool: Tool = {
  readOnly: true,
  schema: {
    name: 'note',
    description: 'Save a short fact for later steps (where something lives, a decision you made). Notes survive between steps.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
  async run(args, ctx) {
    const text = typeof args.text === 'string' ? args.text.trim().slice(0, 300) : '';
    if (!text) throw new ToolError('text is required');
    ctx.ledger.append('note', { text });
    return 'noted';
  },
};

/** Render a plan checklist the way the model wrote it. */
export function renderPlan(items: Array<{ step: string; done: boolean }>): string {
  return items.map((i) => `- [${i.done ? 'x' : ' '}] ${i.step}`).join('\n');
}

export const planTool: Tool = {
  readOnly: true,
  schema: {
    name: 'plan',
    description:
      'Write or update your plan as a checklist. Send the whole list every time, marking finished steps done. The latest plan is kept when old messages are removed.',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: { type: 'object', properties: { step: { type: 'string' }, done: { type: 'boolean' } }, required: ['step'] },
        },
      },
      required: ['items'],
    },
  },
  async run(args, ctx) {
    const raw = Array.isArray(args.items) ? args.items : [];
    const items = raw
      .map((x) => (typeof x === 'string' ? { step: x, done: false } : { step: String((x as { step?: unknown })?.step ?? '').trim(), done: Boolean((x as { done?: unknown })?.done) }))
      .filter((i) => i.step)
      .slice(0, 30)
      .map((i) => ({ step: i.step.slice(0, 200), done: i.done }));
    if (!items.length) throw new ToolError('items is required: a list of {step, done}');
    ctx.ledger.append('plan', { items });
    const left = items.filter((i) => !i.done).length;
    return `Plan saved (${left} of ${items.length} steps left):\n${renderPlan(items)}`;
  },
};

export const skillTool: Tool = {
  readOnly: true,
  schema: {
    name: 'skill',
    description: 'Load the full instructions of a skill listed in the system prompt.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  async run(args, ctx) {
    const body = typeof args.name === 'string' ? (ctx.loadSkill?.(args.name) ?? null) : null;
    if (body === null) throw new ToolError(`unknown skill: ${String(args.name)}`);
    return body;
  },
};
