import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { repoOverview } from '../brief/workingset';
import type { LLM, Message } from '../llm/types';
import { READ_ONLY_TOOLS } from '../tools/index';
import type { Tool, ToolContext } from '../tools/types';
import { norm } from '../tools/types';

/**
 * A bigger model plans, the small one builds. The plan gives the order of work, how the parts connect and how to tell
 * that each step works; it holds no code, so a paid planner costs one short answer.
 */

/** Turns the planner may spend reading before it has to write the plan. */
export const PLAN_TURNS = 12;
/** Shorter than this is not a plan. */
export const MIN_PLAN_CHARS = 200;
/** A longer plan would crowd a small model's window. */
export const MAX_PLAN_CHARS = 9_000;
const DOC_CHARS = 16_000;
const TOOL_CHARS = 12_000;

const SYSTEM = `You plan programming work for a smaller, less capable model that will do it alone. It writes code well in small pieces. It loses track of how pieces connect, forgets requirements, and stops too early. Your plan is there to prevent that.

You may read the repository with the tools. You cannot change anything. When you know enough, answer with the plan and nothing else.

The plan, in Markdown:

## Shape
The files, and the main parts of each. The data everything shares: its exact names, fields and starting values. Exact names of the functions, element ids and events that more than one part uses, and which part calls which.

## Steps
Numbered, in the order to build them, 5 to 10 of them. Each is small enough to write in one go and leaves something that runs. For each: what to build, in which file and function; what it connects to; and one line starting "Check:" that says what to do and what must then be seen (for example: click Add, and a card appears in the first column).

## Easy to get wrong
The 3 to 6 requirements or interactions most likely to be missed or broken, one line each.

Rules: cover every requirement of the task. Choose one design; offer no alternatives. No code beyond names and short data shapes: the other model writes the code. At most 900 words.`;

const DOCS = /[\w./\\-]+\.(?:md|txt|rst)\b/gi;

/** The documents the task names, so that a planner without tools still sees the whole request. */
function namedDocs(root: string, task: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const [m] of task.matchAll(DOCS)) {
    const f = norm(m).replace(/^\.\//, '');
    const p = join(root, f);
    if (seen.has(f) || f.split('/').includes('..') || /^([a-z]:|\/)/i.test(f) || !existsSync(p) || !statSync(p).isFile()) continue;
    seen.add(f);
    const text = readFileSync(p, 'utf8');
    out.push(`# ${f}\n${text.length > DOC_CHARS ? `${text.slice(0, DOC_CHARS)}\n[cut: read the file for the rest]` : text}`);
  }
  return out.join('\n\n');
}

/** What the planner is sent. */
export function planPrompt(root: string, task: string): { system: string; user: string } {
  const docs = namedDocs(root, task);
  return {
    system: SYSTEM,
    user: `# Task for the other model\n${task}\n\n# Repository\n${repoOverview(root, 1500)}${docs ? `\n\n${docs}` : ''}\n\nWrite the plan.`,
  };
}

/** The part of the builder's first message that carries the plan. It is rebuilt with that message after a compaction. */
export const planNote = (plan?: string) =>
  plan
    ? `\n\n# Plan\nA more capable model wrote this plan for you. Build it step by step in this order, and do each step's check before the next step. Keep the names it gives, so the parts fit together. Where it disagrees with the task, the task is right.\n\n${plan}`
    : '';

/** The plan without wrapping fences, cut to size; null when the answer is no plan. */
export function cleanPlan(text: string): string | null {
  let t = text.trim();
  const fence = /^```(?:markdown|md)?\r?\n([\s\S]*?)\r?\n```$/.exec(t);
  if (fence) t = fence[1]!.trim();
  if (t.length < MIN_PLAN_CHARS) return null;
  return t.length > MAX_PLAN_CHARS ? `${t.slice(0, MAX_PLAN_CHARS)}\n[cut]` : t;
}

export interface PlanResult {
  plan: string | null;
  turns: number;
  usage: { prompt: number; completion: number; cacheHit: number };
}

const WRITE_NOW = 'Stop reading. Write the complete plan now, as Markdown, without calling a tool.';

export async function makePlan(llm: LLM, root: string, task: string, ctx: ToolContext): Promise<PlanResult> {
  const tools = new Map<string, Tool>(READ_ONLY_TOOLS.filter((t) => ['read', 'glob', 'grep'].includes(t.schema.name)).map((t) => [t.schema.name, t]));
  const p = planPrompt(root, task);
  const messages: Message[] = [
    { role: 'system', content: p.system },
    { role: 'user', content: p.user },
  ];
  const usage = { prompt: 0, completion: 0, cacheHit: 0 };
  for (let turn = 1; ; turn++) {
    const last = turn >= PLAN_TURNS;
    if (last) messages.push({ role: 'user', content: WRITE_NOW });
    // The tools stay in the last request too: some servers refuse a history with tool calls and no tools.
    const r = await llm.chat({ messages, tools: [...tools.values()].map((t) => t.schema), thinkBudget: 4096 });
    usage.prompt += r.usage.prompt;
    usage.completion += r.usage.completion;
    usage.cacheHit += r.cache?.hit ?? 0;
    const plan = r.toolCalls.length ? null : cleanPlan(r.content);
    if (plan || last) return { plan, turns: turn, usage };
    if (!r.toolCalls.length) {
      messages.push({ role: 'assistant', content: r.content || '(no answer)' }, { role: 'user', content: WRITE_NOW });
      continue;
    }
    messages.push({ role: 'assistant', content: r.content, toolCalls: r.toolCalls });
    for (const c of r.toolCalls) {
      let out: string;
      try {
        const t = tools.get(c.name);
        out = t ? await t.run(c.args, ctx) : `Error: no tool named ${c.name}. You have read, glob and grep.`;
      } catch (e) {
        out = `Error: ${(e as Error).message}`;
      }
      messages.push({ role: 'tool', toolCallId: c.id, content: out.length > TOOL_CHARS ? `${out.slice(0, TOOL_CHARS)}\n[cut]` : out });
    }
  }
}
