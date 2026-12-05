import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CliIO, main, splitRules } from '../src/cli';
import { FakeLLM, say } from './helpers/fake-llm';
import { fixtureFiles, makeRepo } from './helpers/repo';

function io(replies: string[], lines?: string[]): CliIO & { outs: string[]; errs: string[] } {
  const outs: string[] = [];
  const errs: string[] = [];
  const home = mkdtempSync(join(tmpdir(), 'parmanu-home-'));
  const fake = new FakeLLM(replies.map((r) => say(r)));
  return {
    outs,
    errs,
    out: (s) => outs.push(s),
    err: (s) => errs.push(s),
    env: { ANU_HOME: home, CLAUDE_CONFIG_DIR: join(home, 'claude'), ANU_MODEL: 'fake-model', ANU_CTX: '32768', ANU_LIBINDEX: '0' },
    cwd: makeRepo(fixtureFiles('js-add')),
    isTTY: false,
    makeLLM: () => fake,
    ...(lines
      ? {
          lines: (async function* () {
            yield* lines;
          })(),
        }
      : {}),
  };
}

describe('anu -p on the chat engine', () => {
  test('--output-format json prints one result', async () => {
    const x = io(['json answer']);
    expect(await main(['-p', '--output-format', 'json', '--no-global', 'what', 'is', 'it'], x)).toBe(0);
    expect(JSON.parse(x.outs.at(-1)!)).toMatchObject({ type: 'result', result: 'json answer', is_error: false });
  });

  test('--output-format text prints the answer and no run line', async () => {
    const x = io(['plain answer']);
    expect(await main(['-p', '--output-format', 'text', '--no-global', 'hi'], x)).toBe(0);
    expect(x.outs).toEqual(['plain answer']);
  });

  test('--model <provider>/<id> runs the chat engine even without a chat-only flag', async () => {
    const x = io(['provider answer']);
    writeFileSync(join(x.env.ANU_HOME!, 'models.json'), JSON.stringify({ providers: { acme: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'x', models: [{ id: 'm1' }] } } }));
    expect(await main(['-p', '--model', 'acme/m1', '--no-global', 'hi'], x)).toBe(0);
    expect(x.outs.join(' ')).toContain('provider answer');
  });

  test('-c continues the last session', async () => {
    const x = io(['first', 'second']);
    expect(await main(['-p', '--output-format', 'json', '--no-global', 'one'], x)).toBe(0);
    const first = JSON.parse(x.outs.at(-1)!).session_id;
    expect(await main(['-p', '-c', '--output-format', 'json', '--no-global', 'two'], x)).toBe(0);
    expect(JSON.parse(x.outs.at(-1)!).session_id).toBe(first);
  });

  test('a bad --output-format and a missing message are errors', async () => {
    const x = io([]);
    expect(await main(['-p', '--output-format', 'xml', 'hi'], x)).toBe(1);
    expect(await main(['-p', '--output-format', 'json'], x)).toBe(1);
    expect(x.errs.join('\n')).toContain('--output-format must be one of');
    expect(x.errs.join('\n')).toContain('missing message');
  });
});

describe('anu --mode rpc', () => {
  test('reads commands from the lines and answers on stdout', async () => {
    const x = io(['rpc says hi'], [JSON.stringify({ type: 'prompt', id: 1, text: 'hello' })]);
    expect(await main(['--mode', 'rpc', '--no-global'], x)).toBe(0);
    const msgs = x.outs.map((l) => JSON.parse(l));
    expect(msgs[0].type).toBe('ready');
    expect(msgs.find((m) => m.type === 'response' && m.id === 1)).toMatchObject({ ok: true, result: { summary: 'rpc says hi' } });
  });

  test('another --mode is an error', async () => {
    const x = io([]);
    expect(await main(['--mode', 'json'], x)).toBe(1);
  });
});

test('splitRules splits on commas and spaces outside parentheses', () => {
  expect(splitRules([['Bash(git log *),Read', 'Edit'], undefined, ['Bash(npm test)']])).toEqual(['Bash(git log *)', 'Read', 'Edit', 'Bash(npm test)']);
});
