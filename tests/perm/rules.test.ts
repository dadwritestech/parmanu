import { describe, expect, test } from 'bun:test';
import { commandParts, matchCommand, matchPath, matchRule, parseRule, ruleName, subject } from '../../src/perm/rules';

const root = process.platform === 'win32' ? 'C:\\proj' : '/proj';
const rule = (t: string) => parseRule(t, 'test')!;

describe('permission rules', () => {
  test('parsing', () => {
    expect(parseRule('Bash', 's')).toEqual({ tool: 'Bash', text: 'Bash', source: 's' });
    expect(parseRule(' Bash(npm test *) ', 's')).toEqual({ tool: 'Bash', spec: 'npm test *', text: 'Bash(npm test *)', source: 's' });
    expect(parseRule('Bash(*)', 's')?.spec).toBeUndefined();
    expect(parseRule('mcp__github__get_issue', 's')?.tool).toBe('mcp__github__get_issue');
    expect(parseRule('not a rule!', 's')).toBeNull();
    expect(parseRule('', 's')).toBeNull();
  });

  test('names and subjects', () => {
    expect(ruleName('bash')).toBe('Bash');
    expect(ruleName('write')).toBe('Edit');
    expect(ruleName('glob')).toBe('Read');
    expect(ruleName('my_tool')).toBe('my_tool');
    expect(subject('bash', { cmd: ' ls -la ' })).toBe('ls -la');
    expect(subject('edit', { path: 'src/a.ts' })).toBe('src/a.ts');
    expect(subject('glob', { pattern: '*.ts' })).toBeUndefined();
    expect(subject('note', { text: 'x' })).toBeUndefined();
  });

  test('command patterns', () => {
    expect(matchCommand('npm run test:*', 'npm run test')).toBe(true);
    expect(matchCommand('npm run test:*', 'npm run test -- -u')).toBe(true);
    expect(matchCommand('npm run test:*', 'npm run testx')).toBe(false);
    expect(matchCommand('git diff *', 'git diff HEAD~1')).toBe(true);
    expect(matchCommand('git diff *', 'git diff')).toBe(true);
    expect(matchCommand('git diff *', 'git diffx')).toBe(false);
    expect(matchCommand('ls', 'ls')).toBe(true);
    expect(matchCommand('ls', 'ls -la')).toBe(false);
    expect(matchCommand('* --version', 'node --version')).toBe(true);
    expect(commandParts('cd a && npm test; echo ok | tee x || true')).toEqual(['cd a', 'npm test', 'echo ok', 'tee x', 'true']);
  });

  test('path patterns', () => {
    expect(matchPath('src/**', 'src/a/b.ts', root)).toBe(true);
    expect(matchPath('src/**', 'lib/b.ts', root)).toBe(false);
    expect(matchPath('src/*.ts', 'src/a/b.ts', root)).toBe(false);
    expect(matchPath('*.env', 'deep/dir/.env', root)).toBe(true);
    expect(matchPath('*.env', 'deep/dir/env', root)).toBe(false);
    expect(matchPath('.env', 'deep/dir/.env', root)).toBe(true);
    expect(matchPath('*.env', 'deep/prod.env', root)).toBe(true);
    expect(matchPath('./.env', 'deep/.env', root)).toBe(false);
    expect(matchPath('/secrets/', 'secrets/a/b.txt', root)).toBe(true);
    expect(matchPath('~/.ssh/**', `${root}/../home/u/.ssh/id`, root, `${root}/../home/u`)).toBe(true);
  });

  test('a rule against a call', () => {
    expect(matchRule(rule('Bash'), 'bash', { cmd: 'anything' }, root, true)).toBe(true);
    expect(matchRule(rule('Bash(npm test)'), 'set_check', { cmd: 'npm test' }, root, true)).toBe(true);
    expect(matchRule(rule('Bash(npm run dev)'), 'bash_background', { cmd: 'npm run dev' }, root, true)).toBe(true);
    expect(matchRule(rule('Edit(src/**)'), 'write', { path: 'src/x.ts' }, root, true)).toBe(true);
    expect(matchRule(rule('Edit(src/**)'), 'read', { path: 'src/x.ts' }, root, true)).toBe(false);
    expect(matchRule(rule('Read'), 'grep', { pattern: 'x' }, root, true)).toBe(true);
    expect(matchRule(rule('Read(src/**)'), 'glob', { pattern: 'x' }, root, true)).toBe(false);
    expect(matchRule(rule('mcp__github'), 'mcp__github__get_issue', {}, root, true)).toBe(true);
    expect(matchRule(rule('my_tool'), 'my_tool', {}, root, true)).toBe(true);
    // A compound command: allow needs every part, deny any part.
    const cmd = { cmd: 'npm test && rm -rf build' };
    expect(matchRule(rule('Bash(npm test)'), 'bash', cmd, root, true)).toBe(false);
    expect(matchRule(rule('Bash(rm *)'), 'bash', cmd, root, false)).toBe(true);
    expect(matchRule(rule('Bash(npm *)'), 'bash', { cmd: 'npm ci && npm test' }, root, true)).toBe(true);
  });

  test('WebFetch by domain or URL wildcard, WebSearch by query, NotebookEdit by path', () => {
    const url = (u: string) => ({ url: u });
    expect(matchRule(rule('WebFetch(domain:x.dev)'), 'web_fetch', url('https://x.dev/a'), root, true)).toBe(true);
    expect(matchRule(rule('WebFetch(domain:x.dev)'), 'web_fetch', url('https://api.x.dev/a'), root, true)).toBe(true);
    expect(matchRule(rule('WebFetch(domain:x.dev)'), 'web_fetch', url('https://notx.dev/'), root, true)).toBe(false);
    expect(matchRule(rule('WebFetch(domain:*.x.dev)'), 'web_fetch', url('https://x.dev/'), root, true)).toBe(false);
    expect(matchRule(rule('WebFetch(https://x.dev/docs/*)'), 'web_fetch', url('https://x.dev/docs/a/b'), root, true)).toBe(true);
    expect(matchRule(rule('WebFetch'), 'web_fetch', url('https://any.dev/'), root, true)).toBe(true);
    expect(matchRule(rule('WebSearch(bun *)'), 'web_search', { query: 'bun test' }, root, true)).toBe(true);
    expect(matchRule(rule('NotebookEdit(nb/**)'), 'notebook_edit', { path: 'nb/a.ipynb' }, root, true)).toBe(true);
    expect(matchRule(rule('Edit'), 'notebook_edit', { path: 'a.ipynb' }, root, true)).toBe(true);
    expect(ruleName('web_search')).toBe('WebSearch');
    expect(subject('web_fetch', url('https://x.dev/'))).toBe('https://x.dev/');
  });
});
