import type { ToolCall } from './types';

let counter = 0;
const nextId = () => `call_text_${++counter}`;

function toCall(obj: unknown): ToolCall | null {
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name : typeof o.tool === 'string' ? o.tool : null;
  if (!name) return null;
  let args: unknown = o.arguments ?? o.args ?? o.parameters ?? {};
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      return null;
    }
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null;
  return { id: nextId(), name, args: args as Record<string, unknown> };
}

export function parseToolCallsFromText(text: string): { calls: ToolCall[]; failures: number } {
  const calls: ToolCall[] = [];
  let failures = 0;
  const blocks: string[] = [];
  for (const m of text.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) blocks.push(m[1]);
  if (blocks.length === 0) {
    for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) {
      if (/"(name|tool)"\s*:/.test(m[1])) blocks.push(m[1]);
    }
  }
  for (const b of blocks) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(b);
    } catch {
      failures++;
      continue;
    }
    for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
      const c = toCall(item);
      if (c) calls.push(c);
      else failures++;
    }
  }
  return { calls, failures };
}
