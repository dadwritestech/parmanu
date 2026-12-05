import type { Message } from '../llm/types';

export const estTokens = (s: string) => Math.ceil(s.length / 4);

/** Keeps the start (what ran) and the end (where errors and summaries are) of long output. */
export function trimOutput(text: string, maxTokens = 2000): string {
  const maxChars = maxTokens * 4;
  if (text.length <= maxChars) return text;
  const head = text.slice(0, Math.floor(maxChars * 0.4));
  const tail = text.slice(text.length - Math.floor(maxChars * 0.5));
  const cut = text.length - head.length - tail.length;
  return `${head}\n[... ${cut} characters elided; narrow the command or read a smaller range ...]\n${tail}`;
}

const msgTokens = (m: Message) => estTokens(m.content) + (m.toolCalls ? estTokens(JSON.stringify(m.toolCalls)) : 0);

/** Above 75% of the context target, replaces all but the last `keepLast` tool results with a one-line stub. */
export function collapseOld(messages: Message[], ctxTarget: number, keepLast = 2): Message[] {
  const total = messages.reduce((n, m) => n + msgTokens(m), 0);
  if (total <= ctxTarget * 0.75) return messages;
  const toolIdx = messages.flatMap((m, i) => (m.role === 'tool' ? [i] : []));
  const keep = new Set(toolIdx.slice(-keepLast));
  return messages.map((m, i) =>
    m.role === 'tool' && !keep.has(i) && m.content.length > 200
      ? { ...m, content: `[old tool output collapsed: ${m.content.split('\n')[0].slice(0, 120)} ... (${m.content.length} chars)]` }
      : m,
  );
}
