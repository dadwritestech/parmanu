import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Session } from '../../src/agent/session';
import { exportHtml, exportJsonl, importJsonl } from '../../src/sessions/export';
import { shareGist } from '../../src/sessions/share';
import { addTurn, readInfo, readTurns, writeInfo } from '../../src/sessions/turns';

function sample(): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'parmanu-exp-')), '20261101T000000-aaaa');
  const s = new Session(join(dir, 'session.jsonl'));
  s.start({ task: 'fix <b>it</b>', model: 'm', base: 'abc', window: 1000 }, [
    { role: 'system', content: 'you are parmanu' },
    { role: 'user', content: 'fix <b>it</b>' },
  ]);
  s.push({ role: 'assistant', content: 'reading', toolCalls: [{ id: 'c1', name: 'read', args: { path: 'a.ts' } }] });
  s.push({ role: 'tool', toolCallId: 'c1', content: 'const a = 1 && 2;' });
  s.push({ role: 'assistant', content: 'done: see https://example.com/x' });
  addTurn(dir, { line: 0, text: 'fix <b>it</b>', at: 5 });
  writeInfo(dir, { name: 'the fix' });
  return dir;
}

describe('export and import', () => {
  test('HTML holds every message, escaped, with no external assets', () => {
    const html = exportHtml(sample());
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('the fix');
    expect(html).toContain('fix &lt;b&gt;it&lt;/b&gt;');
    expect(html).toContain('const a = 1 &amp;&amp; 2;');
    expect(html).toContain('reading');
    expect(html).toContain('read');
    expect(html).not.toMatch(/<(link|script|img)[^>]+(href|src)=["']?https?:/i);
    expect(html).not.toContain('you are parmanu');
  });

  test('JSONL round trip gives the same messages, turns and name', () => {
    const src = sample();
    const file = join(mkdtempSync(join(tmpdir(), 'parmanu-exp-')), 'out.jsonl');
    writeFileSync(file, exportJsonl(src));
    const runs = mkdtempSync(join(tmpdir(), 'parmanu-runs-'));
    const id = importJsonl(file, runs);
    const dst = join(runs, id);
    expect(Session.load(join(dst, 'session.jsonl')).messages).toEqual(Session.load(join(src, 'session.jsonl')).messages);
    expect(readTurns(dst)).toEqual(readTurns(src));
    expect(readInfo(dst).name).toBe('the fix');
  });

  test('importJsonl rejects a file that is not a anu export', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'parmanu-exp-')), 'bad.jsonl');
    writeFileSync(file, '{"k":"meta"}\n');
    expect(() => importJsonl(file, mkdtempSync(join(tmpdir(), 'parmanu-runs-')))).toThrow('not a parmanu session export');
  });
});

describe('share', () => {
  test('runs gh gist create --secret only after the confirm says yes, and returns the URL', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'parmanu-share-'));
    const html = join(dir, 's.html');
    mkdirSync(dir, { recursive: true });
    writeFileSync(html, '<!doctype html>');
    const calls: string[][] = [];
    const run = async (argv: string[]) => {
      calls.push(argv);
      return { code: 0, out: 'https://gist.github.com/u/123\n', err: '' };
    };
    expect(await shareGist(html, { confirm: async () => false, run })).toBeNull();
    expect(calls).toEqual([]);
    expect(await shareGist(html, { confirm: async () => true, run })).toBe('https://gist.github.com/u/123');
    expect(calls).toEqual([['gh', 'gist', 'create', '--secret', '--desc', 'parmanu session', html]]);
    const fail = async () => ({ code: 1, out: '', err: 'not logged in' });
    expect(shareGist(html, { confirm: async () => true, run: fail })).rejects.toThrow('gh gist create failed: not logged in');
    expect(readFileSync(html, 'utf8')).toBe('<!doctype html>');
  });
});
