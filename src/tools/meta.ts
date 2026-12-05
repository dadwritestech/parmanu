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
