import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import type { HookTable } from '../../src/ext/hook-config';
import { Hooks } from '../../src/ext/hooks';
import type { LLM } from '../../src/llm/types';
import { ChatRuntime } from '../../src/runtime/chat';
import { TuiAsker } from '../../src/tui/dialog';
import { FakeLLM, say } from '../helpers/fake-llm';
import { hookScript } from '../helpers/hooks';
import { fixtureFiles, makeRepo } from '../helpers/repo';

function runtime(llm: LLM, table: HookTable) {
  const root = makeRepo(fixtureFiles('js-add'));
  const hooks = new Hooks(table, root, () => 'run', () => {});
  return new ChatRuntime({
    root,
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0' },
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => llm,
    hooks,
  });
}

/** A hook that appends its event JSON to a file, one line per call; returns the command and the file. */
function recorder(): { command: string; file: string } {
  const file = join(mkdtempSync(join(tmpdir(), 'parmanu-rec-')), 'events.jsonl');
  const p = JSON.stringify(file);
  return { command: hookScript(`require('node:fs').appendFileSync(${p}, JSON.stringify(input) + "\\n");`), file };
}
const lines = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const group = (command: string, matcher = '') => [{ matcher, hooks: [{ command, timeoutMs: 10_000, source: 'test.json' }] }];

describe('SessionEnd, PreCompact and Notification hooks', () => {
  test('PreCompact fires before /compact with the manual trigger and the focus', async () => {
    const rec = recorder();
    const rt = runtime(new FakeLLM([say('ok'), say('the handover note')]), { PreCompact: group(rec.command, 'manual') });
    await rt.prompt('hello');
    await rt.compact('keep the tests');
    const [ev] = lines(rec.file);
    expect(ev).toMatchObject({ hook_event_name: 'PreCompact', trigger: 'manual', custom_instructions: 'keep the tests' });
  });

  test('a PreCompact matcher for auto does not fire on /compact', async () => {
    const rec = recorder();
    const rt = runtime(new FakeLLM([say('ok'), say('note')]), { PreCompact: group(rec.command, 'auto') });
    await rt.prompt('hello');
    await rt.compact();
    expect(lines(rec.file)).toEqual([]);
  });

  test('SessionEnd fires for a session that started here: on /new (clear) and when the chat closes', async () => {
    const rec = recorder();
    const rt = runtime(new FakeLLM([say('ok'), say('ok again')]), { SessionEnd: group(rec.command) });
    await rt.endSession('prompt_input_exit');
    expect(lines(rec.file)).toEqual([]);
    await rt.prompt('hello');
    rt.newSession();
    await rt.prompt('again');
    await rt.endSession('prompt_input_exit');
    // The /new one runs in the background; wait for both lines.
    for (let i = 0; i < 50 && lines(rec.file).length < 2; i++) await Bun.sleep(100);
    expect(lines(rec.file).map((e) => e.reason).sort()).toEqual(['clear', 'prompt_input_exit']);
  });

  test('the chat asker tells Notification hooks it is waiting on the user', async () => {
    const told: string[][] = [];
    const asker = new TuiAsker(
      async () => ({ choice: 'No, refuse', text: 'No, refuse' }),
      (m, t) => told.push([t, m]),
    );
    expect(await asker.approveDestructive('rm -rf build')).toBe(false);
    await asker.ask({ kind: 'clarify', summary: 'Which file?', tried: [], options: ['a'], default: 'a' } as never);
    expect(told).toEqual([
      ['permission_prompt', 'parmanu needs your permission to run: rm -rf build'],
      ['elicitation_dialog', 'parmanu needs your answer: Which file?'],
    ]);
  });
});
