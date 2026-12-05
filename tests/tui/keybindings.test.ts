import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTIONS, keybindingsPath, loadKeybindings, normalizeKey } from '../../src/tui/keybindings';

function home(file?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'parmanu-keys-'));
  const env = { ANU_HOME: dir };
  if (file !== undefined) writeFileSync(keybindingsPath(env), file);
  return env;
}

describe('keybindings', () => {
  test('normalizeKey writes keys the way keyId does', () => {
    expect(normalizeKey('Shift+Ctrl+P')).toBe('ctrl+shift+p');
    expect(normalizeKey('alt+Enter')).toBe('alt+enter');
    expect(normalizeKey('Esc')).toBe('escape');
    expect(normalizeKey('ctrl+pgup')).toBe('ctrl+pageup');
    expect(normalizeKey('F5')).toBe('f5');
    expect(normalizeKey('hyper+k')).toBeNull();
    expect(normalizeKey('ctrl+nope')).toBeNull();
  });

  test('without a file every action has its default keys', () => {
    const b = loadKeybindings(home());
    expect(b.warnings).toEqual([]);
    for (const [id, a] of Object.entries(ACTIONS)) for (const k of a.keys) expect(b.byKey.get(k)).toBe(id);
    expect(b.byKey.get('ctrl+l')).toBe('parmanu.model.select');
    expect(b.byKey.get('alt+enter')).toBe('parmanu.followUp');
  });

  test('the file replaces an action\'s keys and wins over a default on the same key', () => {
    const b = loadKeybindings(home(JSON.stringify({ 'parmanu.model.select': 'Ctrl+K', 'parmanu.copy': ['ctrl+y', 'ctrl+l'] })));
    expect(b.warnings).toEqual([]);
    expect(b.byKey.get('ctrl+k')).toBe('parmanu.model.select');
    expect(b.byKey.get('ctrl+l')).toBe('parmanu.copy');
    expect(b.byKey.get('ctrl+y')).toBe('parmanu.copy');
    expect(b.byKey.has('ctrl+x')).toBe(false);
  });

  test('[] unbinds an action', () => {
    const b = loadKeybindings(home(JSON.stringify({ 'parmanu.exit': [] })));
    expect(b.byKey.has('ctrl+d')).toBe(false);
  });

  test('unknown actions and keys, and bad files, are warned about', () => {
    const env = home(JSON.stringify({ 'parmanu.nope': 'ctrl+k', 'parmanu.copy': 'hyper+c', 'parmanu.exit': 5 }));
    const b = loadKeybindings(env);
    const path = keybindingsPath(env);
    expect(b.warnings).toEqual([
      `${path}: unknown action parmanu.nope`,
      `${path}: parmanu.copy: unknown key hyper+c`,
      `${path}: parmanu.exit: expected a key or a list of keys`,
    ]);
    expect(b.byKey.get('ctrl+d')).toBe('parmanu.exit');
    expect(b.byKey.has('ctrl+x')).toBe(false);
    expect(loadKeybindings(home('{oops')).warnings[0]).toContain('not valid JSON');
    expect(loadKeybindings(home('[1]')).warnings[0]).toContain('expected a JSON object');
    expect(loadKeybindings(home('[1]')).byKey.get('ctrl+l')).toBe('parmanu.model.select');
  });

  test('two actions in the file on one key: the later wins, with a warning', () => {
    const env = home(JSON.stringify({ 'parmanu.copy': 'ctrl+k', 'parmanu.exit': 'ctrl+k' }));
    const b = loadKeybindings(env);
    expect(b.byKey.get('ctrl+k')).toBe('parmanu.exit');
    expect(b.warnings).toEqual([`${keybindingsPath(env)}: ctrl+k is bound to both parmanu.copy and parmanu.exit; parmanu.exit wins`]);
  });
});
