import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, type CliIO } from '../src/cli';
import { fixtureFiles, makeRepo } from './helpers/repo';

function io(env: Record<string, string | undefined>): CliIO & { outs: string[]; errs: string[] } {
  const outs: string[] = [];
  const errs: string[] = [];
  return { outs, errs, out: (s) => outs.push(s), err: (s) => errs.push(s), env, cwd: makeRepo(fixtureFiles('js-add')), isTTY: false };
}
const home = () => mkdtempSync(join(tmpdir(), 'parmanu-home-'));

describe('anu config', () => {
  test('config set writes the global file and config shows the merged settings', async () => {
    const x = io({ ANU_HOME: home() });
    expect(await main(['config', 'set', 'model', 'm1'], x)).toBe(0);
    expect(await main(['config'], x)).toBe(0);
    const shown = JSON.parse(x.outs.at(-1)!);
    expect(shown.model).toBe('m1');
    expect(shown.env.ANU_PROMPT).toBe('full');
    expect(shown.files).toHaveLength(1);
  });

  test('config set --project writes .anu/settings.json in the repo', async () => {
    const x = io({ ANU_HOME: home() });
    expect(await main(['config', 'set', '--project', 'env.ANU_PROMPT', 'long'], x)).toBe(0);
    expect(await main(['config'], x)).toBe(0);
    expect(JSON.parse(x.outs.at(-1)!).env.ANU_PROMPT).toBe('long');
  });

  test('config never shows the API key', async () => {
    const x = io({ ANU_HOME: home(), ANU_API_KEY: 'sk-very-secret' });
    expect(await main(['config'], x)).toBe(0);
    expect(x.outs.join('\n')).not.toContain('sk-very-secret');
  });

  test('a bad key is an error', async () => {
    const x = io({ ANU_HOME: home() });
    expect(await main(['config', 'set', 'colour', 'red'], x)).toBe(1);
    expect(x.errs.join('\n')).toContain('unknown setting');
  });
});

describe('anu -p', () => {
  test('without a task it is an error', async () => {
    const x = io({ ANU_HOME: home(), ANU_MODEL: 'fake-model' });
    expect(await main(['-p'], x)).toBe(1);
    expect(x.errs.join('\n')).toContain('missing task');
  });
});
