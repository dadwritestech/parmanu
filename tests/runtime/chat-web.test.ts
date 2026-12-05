import { describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HeadlessAsker, type ToolAnswer, type ToolRequest } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import { Permissions } from '../../src/perm/policy';
import { ChatRuntime } from '../../src/runtime/chat';
import type { Fetch } from '../../src/tools/web';
import { FakeLLM, call, say } from '../helpers/fake-llm';
import { fixtureFiles, makeRepo } from '../helpers/repo';

class Approver extends HeadlessAsker {
  asked: ToolRequest[] = [];
  async approveTool(r: ToolRequest): Promise<ToolAnswer> {
    this.asked.push(r);
    return 'always';
  }
}

const page: Fetch = async (url) => new Response(`<title>T</title><p>page ${new URL(url).pathname}</p>`, { headers: { 'content-type': 'text/html' } });

function runtime(fake: FakeLLM, env: Record<string, string> = {}, perms = false) {
  const root = makeRepo(fixtureFiles('js-add'));
  const asker = new Approver();
  const rt = new ChatRuntime({
    root,
    env: { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0', ...env },
    model: 'fake-model',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker,
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => fake,
    fetch: page,
    ...(perms ? { permissions: new Permissions({ allow: [], ask: [], deny: [], warnings: [] }, root, 'default') } : {}),
  });
  return { rt, root, asker };
}

const toolNames = (fake: FakeLLM) => fake.requests[0]!.tools!.map((t) => t.name);
const toolResults = (fake: FakeLLM, i: number) => fake.requests[i]!.messages.filter((m) => m.role === 'tool').map((m) => m.content);

describe('web and notebook tools in the chat', () => {
  test('the chat offers them; ANU_WEB=0 leaves the web ones out', async () => {
    const a = new FakeLLM([say('hi')]);
    await runtime(a).rt.prompt('hi');
    expect(toolNames(a)).toEqual(expect.arrayContaining(['web_fetch', 'web_search', 'notebook_read', 'notebook_edit']));
    const b = new FakeLLM([say('hi')]);
    await runtime(b, { ANU_WEB: '0' }).rt.prompt('hi');
    expect(toolNames(b)).not.toContain('web_fetch');
    expect(toolNames(b)).toContain('notebook_read');
  });

  test('web_fetch asks once per site, then the domain rule lets it run', async () => {
    const fake = new FakeLLM([
      call('web_fetch', { url: 'https://x.dev/a' }),
      call('web_fetch', { url: 'https://x.dev/b' }),
      say('read both'),
    ]);
    const { rt, asker } = runtime(fake, {}, true);
    expect((await rt.prompt('read x.dev'))?.summary).toBe('read both');
    expect(asker.asked).toEqual([{ tool: 'WebFetch', detail: 'https://x.dev/a', always: "don't ask again for WebFetch(domain:x.dev)" }]);
    expect(toolResults(fake, 2)).toEqual(['URL: https://x.dev/a\n\nTitle: T\n\npage /a', 'URL: https://x.dev/b\n\nTitle: T\n\npage /b']);
  });

  test('notebook_read reads a notebook in the repo', async () => {
    const fake = new FakeLLM([call('notebook_read', { path: 'n.ipynb' }), say('one cell')]);
    const { rt, root } = runtime(fake);
    writeFileSync(join(root, 'n.ipynb'), JSON.stringify({ cells: [{ cell_type: 'code', source: 'print(1)', outputs: [] }], nbformat: 4, nbformat_minor: 4 }));
    await rt.prompt('read n.ipynb');
    expect(toolResults(fake, 1)).toEqual(['n.ipynb: 1 cells\n\n--- cell 0 [code] ---\nprint(1)']);
  });
});
