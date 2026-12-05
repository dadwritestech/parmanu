import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolSchema } from '../llm/types';
import { toStrArr } from '../util';

export type Confidence = 'low' | 'medium' | 'high';

export interface Understanding {
  goal: string;
  acceptance: string[];
  relevant_files: string[];
  unknowns: string[];
  verify_cmd: string;
  confidence: Confidence;
}

export type ItemStatus = 'pending' | 'done' | 'skipped';

export interface TodoItem {
  id: number;
  text: string;
  files: string[];
  new_files: string[];
  done_when: string;
  status: ItemStatus;
}

const str = { type: 'string' };
const strArr = { type: 'array', items: str };
const confidence = { type: 'string', enum: ['low', 'medium', 'high'] };

export const SUBMIT_UNDERSTANDING: ToolSchema = {
  name: 'submit_understanding',
  description: 'Submit what the task needs. Listed files must exist.',
  parameters: {
    type: 'object',
    properties: { goal: str, acceptance: strArr, relevant_files: strArr, unknowns: strArr, verify_cmd: str, confidence },
    required: ['goal', 'acceptance', 'relevant_files', 'confidence'],
  },
};

export const SUBMIT_PLAN: ToolSchema = {
  name: 'submit_plan',
  description: 'Submit the todo list: 1 to 7 small items in order.',
  parameters: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: { text: str, files: strArr, new_files: strArr, done_when: str },
          required: ['text', 'done_when'],
        },
      },
      confidence,
    },
    required: ['items'],
  },
};

export const DONE: ToolSchema = {
  name: 'done',
  description: 'Finish. parmanu checks files_changed against git and tests_passed against a real test run.',
  parameters: {
    type: 'object',
    properties: { summary: str, files_changed: strArr, tests_passed: { type: 'boolean' } },
    required: ['summary', 'files_changed', 'tests_passed'],
  },
};

type Args = Record<string, unknown> | undefined;

const normPath = (p: string) => p.replaceAll('\\', '/').replace(/^\.\//, '');
const toConfidence = (v: unknown): Confidence => (v === 'low' || v === 'high' ? v : 'medium');

export function parseUnderstanding(a: Args): Understanding {
  const x = a ?? {};
  return {
    goal: String(x.goal ?? '').trim(),
    acceptance: toStrArr(x.acceptance),
    relevant_files: toStrArr(x.relevant_files).map(normPath),
    unknowns: toStrArr(x.unknowns),
    verify_cmd: typeof x.verify_cmd === 'string' ? x.verify_cmd.trim() : '',
    confidence: toConfidence(x.confidence),
  };
}

export function checkUnderstanding(u: Understanding, root: string): string | null {
  if (!u.goal) return 'goal is empty';
  if (u.acceptance.length === 0) return 'give at least one acceptance criterion';
  const missing = u.relevant_files.filter((f) => !existsSync(join(root, f)));
  if (missing.length) return `these files do not exist: ${missing.join(', ')}. List only existing files`;
  return null;
}

export function fallbackUnderstanding(task: string): Understanding {
  return {
    goal: task.slice(0, 300),
    acceptance: ['The task is done and the tests pass'],
    relevant_files: [],
    unknowns: [],
    verify_cmd: '',
    confidence: 'medium',
  };
}

function rawItems(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function parsePlan(a: Args): { items: TodoItem[]; confidence: Confidence } {
  const x = a ?? {};
  const items = rawItems(x.items).map((raw, i): TodoItem => {
    const o = (raw && typeof raw === 'object' ? raw : { text: String(raw) }) as Record<string, unknown>;
    return {
      id: i + 1,
      text: String(o.text ?? '').trim(),
      files: toStrArr(o.files).map(normPath),
      new_files: toStrArr(o.new_files).map(normPath),
      done_when: String(o.done_when ?? '').trim(),
      status: 'pending',
    };
  });
  return { items, confidence: toConfidence(x.confidence) };
}

export function checkPlan(items: TodoItem[], root: string): string | null {
  if (items.length < 1 || items.length > 7) return `the plan must have 1 to 7 items, not ${items.length}`;
  for (const it of items) {
    if (!it.text) return `item ${it.id} has no text`;
    if (!it.done_when) return `item ${it.id} has no done_when`;
    const missing = it.files.filter((f) => !existsSync(join(root, f)));
    if (missing.length) return `item ${it.id} lists files that do not exist: ${missing.join(', ')}. Put files to create in new_files`;
    if (READ_ONLY_ITEM.test(it.text)) {
      return `item ${it.id} only reads or investigates. Reading is already done; every item must change something or run the tests`;
    }
    if (it.files.length + it.new_files.length === 0 && !MENTIONS_TESTS.test(`${it.text} ${it.done_when}`)) {
      return `item ${it.id} changes code but names no files. Put the files it changes in files, or files it creates in new_files`;
    }
  }
  return null;
}

/** Items that only look at code. UNDERSTAND already did this, and such a step can "finish" without any change. */
const READ_ONLY_ITEM = /^\s*(read|review|understand|explore|investigate|inspect|examine|analy[sz]e|look (at|into)|study|check out|familiari[sz]e)\b/i;

const MENTIONS_TESTS = /\b(tests?|verify|check)\b/i;

/** Renumbers the items and appends a test item if no item runs or mentions the tests. */
export function finalizePlan(items: TodoItem[], verifyCmd: string | null | undefined): TodoItem[] {
  const out = items.map((it, i) => ({ ...it, id: i + 1 }));
  if (!out.some((it) => MENTIONS_TESTS.test(`${it.text} ${it.done_when}`))) {
    out.push({
      id: out.length + 1,
      text: 'Run the tests and fix any failures',
      files: [],
      new_files: [],
      done_when: verifyCmd ? `\`${verifyCmd}\` passes` : 'the tests pass',
      status: 'pending',
    });
  }
  return out;
}

export function fallbackPlan(task: string): TodoItem[] {
  return [{ id: 1, text: task.slice(0, 1500), files: [], new_files: [], done_when: 'the task is done and the tests pass', status: 'pending' }];
}

const MARK: Record<ItemStatus, string> = { pending: '[ ]', done: '[x]', skipped: '[-]' };

export function digest(items: TodoItem[], notes: string[], assumptions: string[]): string {
  return [
    'Todo:',
    ...items.map((it) => `${MARK[it.status]} ${it.id}. ${it.text}`),
    notes.length ? `Notes:\n${notes.map((n) => `- ${n}`).join('\n')}` : '',
    assumptions.length ? `Assumptions:\n${assumptions.map((n) => `- ${n}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function itemText(item: TodoItem, failureNote?: string | null): string {
  return [
    `${item.id}. ${item.text}`,
    `Done when: ${item.done_when}`,
    item.files.length ? `Files: ${item.files.join(', ')}` : '',
    item.new_files.length ? `New files: ${item.new_files.join(', ')}` : '',
    failureNote ? `Your last attempt at this step failed these checks. Fix them:\n${failureNote}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
