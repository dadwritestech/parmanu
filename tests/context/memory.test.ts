import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRules } from '../../src/context/files';
import { memoryPath, remember } from '../../src/context/memory';
import { makeRepo } from '../helpers/repo';

describe('memory', () => {
  test('project memory goes to AGENTS.md, or to CLAUDE.md when only that exists', () => {
    const env = { ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-mem-')) };
    const a = makeRepo({ 'a.txt': 'x\n' });
    expect(memoryPath('project', a, env)).toBe(join(a, 'AGENTS.md'));
    const c = makeRepo({ 'CLAUDE.md': '# Rules\n' });
    expect(memoryPath('project', c, env)).toBe(join(c, 'CLAUDE.md'));
    expect(memoryPath('user', c, env)).toBe(join(env.ANU_HOME, 'AGENTS.md'));
  });

  test('remember appends a list line in the file own line endings', () => {
    const env = { ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-mem-')) };
    const root = makeRepo({ 'AGENTS.md': '# Rules\r\n- old' });
    remember('project', 'use bun,\n not npm', root, env);
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('# Rules\r\n- old\r\n- use bun, not npm\r\n');
    const user = remember('user', 'answer briefly', root, env);
    expect(readFileSync(user, 'utf8')).toBe('- answer briefly\n');
    expect(() => remember('user', '  ', root, env)).toThrow('Nothing to remember');
  });

  test('local memory is kept out of git once, and loadRules reads it', () => {
    const env = { ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-mem-')) };
    const root = makeRepo({ 'AGENTS.md': 'Shared.\n' });
    remember('local', 'my port is 3001', root, env);
    remember('local', 'my shell is fish', root, env);
    expect(readFileSync(join(root, 'AGENTS.local.md'), 'utf8')).toBe('- my port is 3001\n- my shell is fish\n');
    const exclude = readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude.split('\n').filter((l) => l === '/AGENTS.local.md')).toHaveLength(1);
    const home = mkdtempSync(join(tmpdir(), 'parmanu-home-'));
    remember('user', 'be brief', root, { ANU_HOME: join(home, '.anu') });
    expect(loadRules(root, home, false).map((r) => r.text.trim())).toEqual(['Shared.', '- my port is 3001\n- my shell is fish']);
    expect(loadRules(root, home, true)[0]).toMatchObject({ scope: 'global', text: '- be brief\n' });
  });

  test('CLAUDE.local.md is read too', () => {
    const root = makeRepo({ 'CLAUDE.local.md': 'Mine.\n' });
    writeFileSync(join(root, 'AGENTS.md'), 'Ours.\n');
    expect(loadRules(root, mkdtempSync(join(tmpdir(), 'parmanu-home-')), false).map((r) => r.text.trim())).toEqual(['Ours.', 'Mine.']);
  });
});
