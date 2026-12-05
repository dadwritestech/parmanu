import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastTurn, Session, shrinkToolResults } from '../../src/agent/session';
import type { Message } from '../../src/llm/types';

const path = () => join(mkdtempSync(join(tmpdir(), 'parmanu-sess-')), 'session.jsonl');
const sys: Message = { role: 'system', content: 'sys' };
const user: Message = { role: 'user', content: 'task' };
const asst = (id: string): Message => ({ role: 'assistant', content: '', toolCalls: [{ id, name: 'read', args: { path: 'a' } }] });
const tool = (id: string, content = 'ok'): Message => ({ role: 'tool', toolCallId: id, content });
const META = { task: 't', model: 'm', base: 'abc', window: 8000 };

describe('session', () => {
  test('a reloaded session has the same messages, state and compaction count', () => {
    const p = path();
    const s = new Session(p);
    s.start(META, [sys, user]);
    s.push(asst('1'));
    s.push(tool('1'));
    s.setState({ turn: 1, check: 'x' });
    s.rebase([sys, { role: 'user', content: 'handover' }], 'compact-soft', 5000);
    s.push(asst('2'));
    s.push(tool('2'));
    s.setState({ turn: 2 });
    const r = Session.load(p);
    expect(r.messages).toEqual(s.messages);
    expect(r.state).toEqual({ turn: 2, check: 'x' });
    expect(r.compactions).toBe(1);
    expect(r.meta?.task).toBe('t');
  });

  test('a reply whose tool calls never got results is dropped on load, and a torn last line is ignored', () => {
    const p = path();
    const s = new Session(p);
    s.start(META, [sys, user]);
    s.push(asst('1'));
    s.push(tool('1'));
    s.push(asst('2'));
    appendFileSync(p, '{"k":"msg","m":{"role":"tool"');
    expect(Session.load(p).messages).toHaveLength(4);
    expect(Session.load(p).messages).toHaveLength(4);
  });

  test('tokens() uses the server count and estimates only what came after it', () => {
    const s = new Session(path());
    s.start(META, [sys, user]);
    s.observe(1000, 2);
    expect(s.tokens()).toBe(1000);
    s.push(tool('1', 'x'.repeat(320)));
    expect(s.tokens()).toBe(1000 + 106);
  });

  test('shrinkToolResults keeps the newest results and the head and tail of old ones', () => {
    const ms = [tool('1', 'A'.repeat(50) + 'B'.repeat(1000) + 'C'.repeat(50)), tool('2', 'D'.repeat(2000))];
    const out = shrinkToolResults(ms, 200, 1);
    expect(out[0].content.startsWith('A'.repeat(50))).toBe(true);
    expect(out[0].content.endsWith('C'.repeat(50))).toBe(true);
    expect(out[0].content).toContain('characters cut');
    expect(out[1]).toBe(ms[1]);
  });

  test('lastTurn is the last tool-calling reply with its results', () => {
    expect(lastTurn([sys, user, asst('1'), tool('1'), asst('2'), tool('2')])).toEqual([asst('2'), tool('2')]);
    expect(lastTurn([sys, user, { role: 'assistant', content: 'hi' }])).toEqual([]);
  });
});
