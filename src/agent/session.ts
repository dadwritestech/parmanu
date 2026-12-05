import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Message } from '../llm/types';

/**
 * The conversation, kept append-only so the server's prompt cache stays warm (on a hybrid model a cache can't be
 * rolled back, so editing old messages costs a full re-prefill). Every message goes to disk as it is added, so a
 * run can be resumed after a crash: the latest `base` record plus the messages after it rebuild the conversation.
 */
export type SessionRecord =
  | { k: 'meta'; task: string; model: string; base: string; window: number }
  | { k: 'base'; messages: Message[]; reason: string; tokensBefore: number }
  | { k: 'msg'; m: Message }
  | { k: 'usage'; prompt: number; count: number }
  | { k: 'state'; data: Record<string, unknown> };

/** About 3.2 characters per token for code and logs; slightly high on purpose, so budgets err on the safe side. */
export const estimate = (m: Message) =>
  Math.ceil((m.content.length + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0)) / 3.2) + 6;

export class Session {
  messages: Message[] = [];
  /** Prompt tokens the server counted for the first `measuredCount` messages. */
  private measured = 0;
  private measuredCount = 0;
  meta: Extract<SessionRecord, { k: 'meta' }> | null = null;
  state: Record<string, unknown> = {};
  compactions = 0;
  /** Sees every record as it is written (the chat transcript). Read-only: it must not change the record. */
  onWrite?: (r: SessionRecord) => void;

  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
  }

  private write(r: SessionRecord): void {
    appendFileSync(this.path, JSON.stringify(r) + '\n');
    this.onWrite?.(r);
  }

  start(meta: Omit<Extract<SessionRecord, { k: 'meta' }>, 'k'>, messages: Message[]): void {
    this.meta = { k: 'meta', ...meta };
    this.write(this.meta);
    this.rebase(messages, 'start', 0);
  }

  push(m: Message): void {
    this.messages.push(m);
    this.write({ k: 'msg', m });
  }

  /** Replaces the conversation (after a compaction) and records it as the new starting point for a resume. */
  rebase(messages: Message[], reason: string, tokensBefore: number): void {
    this.messages = [...messages];
    this.measured = 0;
    this.measuredCount = 0;
    if (reason !== 'start') this.compactions++;
    this.write({ k: 'base', messages: this.messages, reason, tokensBefore });
  }

  /** Drops the messages from `count` on, without counting a compaction: a repeated reply left in the history invites the next. */
  truncate(count: number, reason: string): void {
    if (count >= this.messages.length) return;
    this.messages = this.messages.slice(0, count);
    if (this.measuredCount > count) {
      this.measured = 0;
      this.measuredCount = 0;
    }
    this.write({ k: 'base', messages: this.messages, reason, tokensBefore: 0 });
  }

  /** Records the server's prompt-token count for the request that was just sent. */
  observe(promptTokens: number, count: number): void {
    if (promptTokens <= 0) return;
    this.measured = promptTokens;
    this.measuredCount = count;
    this.write({ k: 'usage', prompt: promptTokens, count });
  }

  setState(data: Record<string, unknown>): void {
    this.state = { ...this.state, ...data };
    this.write({ k: 'state', data });
  }

  /** Prompt tokens the current conversation would take: the server's last count plus an estimate of what was added. */
  tokens(): number {
    const known = this.measuredCount <= this.messages.length ? this.measured : 0;
    const from = known ? this.measuredCount : 0;
    let n = known;
    for (let i = from; i < this.messages.length; i++) n += estimate(this.messages[i]);
    return n;
  }

  /** Rebuilds a session from its file. A reply whose tool calls never got results (a crash mid-turn) is dropped. */
  static load(path: string): Session {
    if (!existsSync(path)) throw new Error(`no session at ${path}`);
    const s = new Session(path);
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let r: SessionRecord;
      try {
        r = JSON.parse(line);
      } catch {
        continue; // a line cut off by the crash
      }
      if (r.k === 'meta') s.meta = r;
      else if (r.k === 'base') {
        s.messages = [...r.messages];
        s.measured = 0;
        s.measuredCount = 0;
        if (r.reason !== 'start') s.compactions++;
      } else if (r.k === 'msg') s.messages.push(r.m);
      else if (r.k === 'usage') {
        s.measured = r.prompt;
        s.measuredCount = r.count;
      } else if (r.k === 'state') s.state = { ...s.state, ...r.data };
    }
    s.dropDangling();
    return s;
  }

  private dropDangling(): void {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.role !== 'assistant' || !m.toolCalls?.length) continue;
      const answered = new Set(this.messages.slice(i + 1).filter((x) => x.role === 'tool').map((x) => x.toolCallId));
      if (m.toolCalls.every((c) => answered.has(c.id))) return;
      this.messages = this.messages.slice(0, i);
      this.write({ k: 'base', messages: this.messages, reason: 'resume', tokensBefore: 0 });
      return;
    }
  }
}

/** Cuts long old tool results down to their start and end, so a compaction request itself always fits. */
export function shrinkToolResults(messages: Message[], maxChars: number, keepLast = 2): Message[] {
  const toolIdx = messages.flatMap((m, i) => (m.role === 'tool' ? [i] : []));
  const keep = new Set(toolIdx.slice(-keepLast));
  return messages.map((m, i) => {
    if (m.role !== 'tool' || keep.has(i) || m.content.length <= maxChars) return m;
    const head = m.content.slice(0, Math.floor(maxChars * 0.4));
    const tail = m.content.slice(-Math.floor(maxChars * 0.5));
    return { ...m, content: `${head}\n[... ${m.content.length - head.length - tail.length} characters cut ...]\n${tail}` };
  });
}

/** The messages that make up the last complete turn: an assistant reply with tool calls and all its results. */
export function lastTurn(messages: Message[]): Message[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant') return m.toolCalls?.length ? messages.slice(i) : [];
  }
  return [];
}
