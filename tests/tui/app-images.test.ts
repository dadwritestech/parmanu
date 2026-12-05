import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeadlessAsker } from '../../src/ask/asker';
import { DEFAULT_ENV } from '../../src/config/settings';
import type { LLM } from '../../src/llm/types';
import type { Registry } from '../../src/models/registry';
import { ChatRuntime } from '../../src/runtime/chat';
import { App } from '../../src/tui/app';
import { FakeLLM, say } from '../helpers/fake-llm';
import { FakeTerminal } from '../helpers/fake-term';
import { fixtureFiles, makeRepo } from '../helpers/repo';

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await Bun.sleep(5);
  }
}

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const B64 = Buffer.from(PNG).toString('base64');

const registry: Registry = {
  warnings: [],
  providers: { local: { baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', models: [{ id: 'eyes', input: ['text', 'image'] }] } },
};

function setup(llm: LLM, model: string, clipboard: () => Uint8Array | null) {
  const root = makeRepo({ ...fixtureFiles('js-add'), 'shot.png': '' });
  writeFileSync(join(root, 'shot.png'), PNG);
  const env = { ...DEFAULT_ENV, ANU_CTX: '32768', ANU_LIBINDEX: '0', ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-appi-')) };
  const rt = new ChatRuntime({
    root,
    env,
    model,
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    asker: new HeadlessAsker(),
    includeGlobal: false,
    wallMs: 120_000,
    makeLLM: () => llm,
    registry,
  });
  const term = new FakeTerminal(100, 30);
  const app = new App(rt, term, {
    root,
    version: '0.1.0',
    env,
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    history: [],
    saveHistory: () => {},
    listModels: async () => [],
    registry: () => registry,
    readClipboardImage: clipboard,
  });
  return { app, term, rt };
}

describe('App: images', () => {
  test('Alt+V attaches the clipboard image; it shows above the box and goes with the message', async () => {
    const fake = new FakeLLM([say('a red square')]);
    const { app, term, rt } = setup(fake, 'eyes', () => PNG);
    app.start();
    term.send('\x1bv');
    await until(() => term.text().includes('[image: clipboard-1.png, 1 KB]'));
    term.send('what is this?\r');
    await until(() => !rt.busy && term.text().includes('a red square'));
    const user = fake.requests[0]!.messages[1]!;
    expect(user.images).toEqual([{ mime: 'image/png', data: B64 }]);
    expect(term.text()).toContain('> what is this?');
    app.quit();
  });

  test('@image in the text goes as a picture and the text keeps the path', async () => {
    const fake = new FakeLLM([say('ok')]);
    const { app, term, rt } = setup(fake, 'eyes', () => null);
    app.start();
    await app.send('compare @shot.png with @gone.png');
    await until(() => !rt.busy && term.text().includes('ok'));
    const user = fake.requests[0]!.messages[1]!;
    expect(user.content).toContain('compare @shot.png with @gone.png');
    expect(user.images?.map((i) => i.mime)).toEqual(['image/png']);
    expect(term.text()).toContain('@gone.png: no such file');
    app.quit();
  });

  test('a model without image input refuses Alt+V and sends @image paths as plain text', async () => {
    const fake = new FakeLLM([say('ok')]);
    let asked = 0;
    const { app, term, rt } = setup(fake, 'fake-model', () => (asked++, PNG));
    app.start();
    term.send('\x1bv');
    await until(() => term.text().includes('fake-model does not take images'));
    expect(asked).toBe(0);
    await app.send('see @shot.png');
    await until(() => !rt.busy && term.text().includes('ok'));
    expect(fake.requests[0]!.messages[1]!.images).toBeUndefined();
    app.quit();
  });

  test('an empty clipboard says so; Ctrl+C clears pasted images with the box', async () => {
    let clip: Uint8Array | null = null;
    const { app, term } = setup(new FakeLLM([]), 'eyes', () => clip);
    app.start();
    term.send('\x1bv');
    await until(() => term.text().includes('The clipboard has no image.'));
    clip = PNG;
    term.send('\x1bv');
    await until(() => term.text().includes('[image: clipboard-1.png'));
    term.send('\x03');
    await until(() => !term.text().includes('[image: clipboard-1.png'));
    app.quit();
  });
});
