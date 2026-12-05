import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Env } from '../../src/config/settings';
import { readAuth } from '../../src/models/auth';
import type { Registry } from '../../src/models/registry';
import { type CommandHost, runCommand, scopedModels } from '../../src/tui/commands';
import { Dialog, type DialogResult, type DialogSpec } from '../../src/tui/dialog';

const reg: Registry = {
  warnings: [],
  providers: {
    local: { baseUrl: 'http://x/v1', api: 'openai-completions', models: [] },
    acme: { baseUrl: 'http://acme.test/v1', api: 'openai-completions', models: [{ id: 'big' }] },
  },
};

function host(over: Partial<CommandHost> = {}, answers: DialogResult[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'parmanu-cm-'));
  const notes: string[] = [];
  const picked: DialogSpec[] = [];
  const st = { runId: 'r', model: 'm1', busy: false, turns: 0 };
  const h = {
    runtime: {
      state: () => ({ ...st }),
      setModel: (m: string) => {
        st.model = m;
      },
      busy: false,
    },
    note: (t: string) => notes.push(t),
    pick: async (s: DialogSpec) => {
      picked.push(s);
      return answers.shift() ?? null;
    },
    clearTranscript() {},
    replay() {},
    setEditor() {},
    quit() {},
    env: { ANU_HOME: join(root, 'home') } as Env,
    root,
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: undefined,
    ...over,
  } as unknown as CommandHost;
  return { h, notes, picked, st };
}

describe('model commands', () => {
  test('/model offers the server models, then provider models; picking one sets its ref', async () => {
    const t = host({ registry: () => reg, listModels: async () => ['m1', 'm2'] }, [{ choice: 'acme/big', text: 'acme/big' }]);
    await runCommand('/model', t.h);
    expect(t.picked[0]!.options).toEqual(['m1', 'm2', 'acme/big']);
    expect(t.picked[0]!.initial).toBe(0);
    expect(t.st.model).toBe('acme/big');
    expect(t.notes).toEqual(['Model: acme/big']);
  });

  test('/model still offers provider models when the server cannot be listed', async () => {
    const t = host({
      registry: () => reg,
      listModels: async () => {
        throw new Error('GET /models: HTTP 500');
      },
    });
    await runCommand('/model', t.h);
    expect(t.notes).toEqual(['Local models: GET /models: HTTP 500']);
    expect(t.picked[0]!.options).toEqual(['acme/big']);
  });

  test('/scoped-models saves the list Ctrl+P cycles; clear empties it', async () => {
    const t = host();
    await runCommand('/scoped-models a b,c', t.h);
    expect(scopedModels(t.h.env)).toEqual(['a', 'b', 'c']);
    expect(JSON.parse(readFileSync(join(t.h.env.ANU_HOME!, 'settings.json'), 'utf8')).env.ANU_SCOPED_MODELS).toBe('a,b,c');
    await runCommand('/scoped-models clear', t.h);
    expect(scopedModels(t.h.env)).toEqual([]);
  });

  test('/login saves the key from a masked dialog and never shows it; /logout removes it', async () => {
    const t = host({ registry: () => reg }, [{ choice: 'acme', text: 'acme' }, { text: 'sk-secret-123' }]);
    await runCommand('/login', t.h);
    expect(t.picked[0]!.options).toEqual(['acme']);
    expect(t.picked[1]!.mask).toBe(true);
    expect(readAuth(t.h.env).acme?.apiKey).toBe('sk-secret-123');
    expect(t.notes.join('\n')).not.toContain('sk-secret-123');
    await runCommand('/logout acme', t.h);
    expect(t.notes.at(-1)).toBe('Removed the key for acme.');
    expect(readAuth(t.h.env).acme).toBeUndefined();
  });

  test('/login refuses a key typed on the command line', async () => {
    const t = host();
    await runCommand('/login acme sk-x', t.h);
    expect(t.notes[0]).toContain('type the key in the dialog');
    expect(readAuth(t.h.env).acme).toBeUndefined();
  });

  test('a masked dialog shows dots, not the typed text', () => {
    const d = new Dialog({ title: 'k', options: [], freeText: true, mask: true }, () => {});
    for (const ch of 'abc') d.handle({ name: ch, text: ch });
    const out = d.render(40).join('\n');
    expect(out).toContain('•••');
    expect(out).not.toContain('abc');
  });
});
