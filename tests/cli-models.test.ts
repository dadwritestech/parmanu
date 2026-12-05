import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type CliIO, main } from '../src/cli';
import { fixtureFiles, makeRepo } from './helpers/repo';

function io(env: Record<string, string | undefined>, cwd = makeRepo(fixtureFiles('js-add'))): CliIO & { outs: string[]; errs: string[] } {
  const outs: string[] = [];
  const errs: string[] = [];
  return { outs, errs, out: (s) => outs.push(s), err: (s) => errs.push(s), env, cwd, isTTY: false };
}
const home = () => mkdtempSync(join(tmpdir(), 'parmanu-home-'));

const server = Bun.serve({
  port: 0,
  fetch: () =>
    Response.json({ data: [{ id: 'qwen-a', status: { value: 'loaded' } }, { id: 'gemma-b', status: { value: 'unloaded' } }] }),
});
afterAll(() => server.stop(true));
const base = `http://127.0.0.1:${server.port}/v1`;

describe('parmanu models on the command line', () => {
  test('--list-models prints server models (loaded first) and models.json models; a query filters', async () => {
    const h = home();
    writeFileSync(join(h, 'models.json'), JSON.stringify({ providers: { openai: { models: [{ id: 'gpt-x' }] } } }));
    const x = io({ ANU_HOME: h, ANU_BASE_URL: base });
    expect(await main(['--list-models'], x)).toBe(0);
    expect(x.outs).toEqual(['qwen-a  ● loaded', 'gemma-b', 'openai/gpt-x']);
    const y = io({ ANU_HOME: h, ANU_BASE_URL: base });
    expect(await main(['--list-models', 'gemma'], y)).toBe(0);
    expect(y.outs).toEqual(['gemma-b']);
  });

  test('anu trust records the project, so its models.json is read', async () => {
    const h = home();
    const repo = makeRepo(fixtureFiles('js-add'));
    mkdirSync(join(repo, '.anu'), { recursive: true });
    writeFileSync(join(repo, '.anu', 'models.json'), JSON.stringify({ providers: { local: { models: [{ id: 'proj-model' }] } } }));
    const before = io({ ANU_HOME: h, ANU_BASE_URL: base }, repo);
    await main(['--list-models', 'proj'], before);
    expect(before.outs).toEqual([]);
    expect(before.errs.join('\n')).toContain('not trusted');
    const t = io({ ANU_HOME: h }, repo);
    expect(await main(['trust'], t)).toBe(0);
    expect(JSON.parse(readFileSync(join(h, 'trusted.json'), 'utf8')).projects).toEqual([resolve(repo)]);
    const after = io({ ANU_HOME: h, ANU_BASE_URL: base }, repo);
    await main(['--list-models', 'proj'], after);
    expect(after.outs).toEqual(['proj-model']);
  });

  test('--thinking takes only a known level', async () => {
    const x = io({ ANU_HOME: home(), ANU_MODEL: 'm' });
    x.isTTY = true;
    expect(await main(['--thinking', 'loud'], x)).toBe(1);
    expect(x.errs.join('\n')).toContain('--thinking must be one of: off, minimal, low, medium, high, xhigh, max');
  });

  test('the help names the new flags and the real ANU_THINK default', async () => {
    const x = io({});
    expect(await main(['--help'], x)).toBe(0);
    const u = x.outs.join('\n');
    expect(u).toContain('--thinking <level>');
    expect(u).toContain('--list-models [query]');
    expect(u).toContain('anu trust');
    expect(u).toContain('default 4096,384');
    expect(u).not.toContain('8192,1536');
  });
});
