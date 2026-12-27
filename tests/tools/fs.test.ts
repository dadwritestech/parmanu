import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruneHistory } from '../../src/agent/session';
import type { Message } from '../../src/llm/types';
import { copiedNote } from '../../src/tools/note';
import { editTool, globTool, grepTool, readTool, writeTool } from '../../src/tools/fs';
import { makeCtx } from '../helpers/ctx';
import { makeRepo } from '../helpers/repo';

describe('read', () => {
  test('nothing that looks like indentation stands between the line number and the line', async () => {
    const root = makeRepo({ 'a.py': 'def f():\n    return 1\n' });
    expect(await readTool.run({ path: 'a.py' }, makeCtx(root))).toBe('    1|def f():\n    2|    return 1');
  });

  test('returns numbered lines and paging hints', async () => {
    const root = makeRepo({ 'a.txt': Array.from({ length: 10 }, (_, i) => `line${i + 1}`).join('\n') });
    const out = await readTool.run({ path: 'a.txt', offset: 3, limit: 2 }, makeCtx(root));
    expect(out).toContain('    3|line3');
    expect(out).toContain('    4|line4');
    expect(out).not.toContain('line5');
    expect(out).toContain('offset=5');
  });

  test('rejects paths outside the repo', async () => {
    const root = makeRepo({ 'a.txt': 'a' });
    await expect(readTool.run({ path: '../x' }, makeCtx(root))).rejects.toThrow('outside the repository');
  });

  test("with ANU_EXEC, a path under the container's workdir maps onto the repo root", async () => {
    const root = makeRepo({ 'a.txt': 'hello' });
    const saved = process.env.ANU_EXEC;
    process.env.ANU_EXEC = 'docker exec -e BASH_ENV=/root/.bashrc -w /testbed box';
    try {
      expect(await readTool.run({ path: '/testbed/a.txt' }, makeCtx(root))).toContain('hello');
      await writeTool.run({ path: '/testbed/sub/b.txt', content: 'b' }, makeCtx(root));
      expect(readFileSync(join(root, 'sub', 'b.txt'), 'utf8')).toBe('b');
      await expect(readTool.run({ path: '/etc/passwd' }, makeCtx(root))).rejects.toThrow('relative to the repository root');
    } finally {
      if (saved === undefined) delete process.env.ANU_EXEC;
      else process.env.ANU_EXEC = saved;
    }
  });
});

describe('edit', () => {
  test('replaces a unique match and records it', async () => {
    const root = makeRepo({ 'a.js': 'const x = 1;\nconst y = 2;\n' });
    const ctx = makeCtx(root);
    await editTool.run({ path: 'a.js', old: 'const y = 2;', new: 'const y = 3;' }, ctx);
    expect(readFileSync(join(root, 'a.js'), 'utf8')).toBe('const x = 1;\nconst y = 3;\n');
    expect(ctx.edits).toEqual([{ path: 'a.js', ok: true }]);
  });

  test('fails on zero matches and records the failure', async () => {
    const root = makeRepo({ 'a.js': 'abc\n' });
    const ctx = makeCtx(root);
    await expect(editTool.run({ path: 'a.js', old: 'zzz', new: 'y' }, ctx)).rejects.toThrow('not found');
    expect(ctx.edits[0].ok).toBe(false);
  });

  test('fails on more than one match', async () => {
    const root = makeRepo({ 'a.js': 'x\nx\n' });
    await expect(editTool.run({ path: 'a.js', old: 'x', new: 'y' }, makeCtx(root))).rejects.toThrow('2 places');
  });

  test('handles CRLF files when the model sends LF', async () => {
    const root = makeRepo({ 'a.py': 'def f():\r\n    return 1\r\n' });
    await editTool.run({ path: 'a.py', old: 'def f():\n    return 1', new: 'def f():\n    return 2' }, makeCtx(root));
    expect(readFileSync(join(root, 'a.py'), 'utf8')).toBe('def f():\r\n    return 2\r\n');
  });

  test('tolerates wrong indentation and keeps the file indentation', async () => {
    // A 9B model read "    2    return a - b;" in the numbered view and sent 4 spaces where the file has 2.
    const root = makeRepo({ 'math.js': 'export function add(a, b) {\n  return a - b;\n}\n' });
    const ctx = makeCtx(root);
    await editTool.run({ path: 'math.js', old: '    return a - b;', new: '    return a + b;' }, ctx);
    expect(readFileSync(join(root, 'math.js'), 'utf8')).toBe('export function add(a, b) {\n  return a + b;\n}\n');
    expect(ctx.edits).toEqual([{ path: 'math.js', ok: true }]);
  });

  test('re-indents multi-line edits by the indentation difference', async () => {
    const root = makeRepo({ 'a.py': 'class A:\n    def f(self):\n        return 1\n' });
    await editTool.run({ path: 'a.py', old: 'def f(self):\n    return 1', new: 'def f(self):\n    x = 1\n    return x' }, makeCtx(root));
    expect(readFileSync(join(root, 'a.py'), 'utf8')).toBe('class A:\n    def f(self):\n        x = 1\n        return x\n');
  });

  test('maps indentation per level when the model is off by different amounts', async () => {
    // Seen live from a 9B model: body 4 spaces (file has 2), closing brace 2 spaces (file has 0).
    const root = makeRepo({ 'math.js': 'export function add(a, b) {\n  return a - b;\n}\n' });
    await editTool.run(
      { path: 'math.js', old: 'export function add(a, b) {\n    return a - b;\n  }', new: 'export function add(a, b) {\n    if (!b) return a;\n    return a + b;\n  }' },
      makeCtx(root),
    );
    expect(readFileSync(join(root, 'math.js'), 'utf8')).toBe('export function add(a, b) {\n  if (!b) return a;\n  return a + b;\n}\n');
  });

  // anyio-1343, 27B: read showed "  12  code", so the model copied the two-space gap into old as indentation.
  test('new lines next to a wrongly indented match keep their own correct indentation', async () => {
    const root = makeRepo({ 'a.py': 'class A:\n    def f(self):\n        x = 1\n        return x\n\n    def z(self):\n        pass\n' });
    await editTool.run(
      {
        path: 'a.py',
        old: '          x = 1\n          return x\n\n    def z(self):',
        new: '          x = 1\n          return x\n\n    def g(self):\n        if self:\n            return 2\n\n    def z(self):',
      },
      makeCtx(root),
    );
    expect(readFileSync(join(root, 'a.py'), 'utf8')).toBe(
      'class A:\n    def f(self):\n        x = 1\n        return x\n\n    def g(self):\n        if self:\n            return 2\n\n    def z(self):\n        pass\n',
    );
  });

  test('a new top-level block after a wrongly indented match stays at the top level', async () => {
    const root = makeRepo({ 'a.py': 'class A:\n    def f(self):\n        with x:\n            go()\n' });
    await editTool.run(
      {
        path: 'a.py',
        old: '          with x:\n              go()',
        new: '          with x:\n              go()\n\n\nclass B:\n    def g(self):\n        with y:\n            run()',
      },
      makeCtx(root),
    );
    expect(readFileSync(join(root, 'a.py'), 'utf8')).toBe(
      'class A:\n    def f(self):\n        with x:\n            go()\n\n\nclass B:\n    def g(self):\n        with y:\n            run()\n',
    );
  });

  test('a new line above the matched levels moves with them when that lands on a real level', async () => {
    const root = makeRepo({ 'a.py': 'class A:\n    def f(self):\n        return 1\n' });
    await editTool.run({ path: 'a.py', old: '    return 1', new: '    return 1\n\ndef g(self):\n    return 2' }, makeCtx(root));
    expect(readFileSync(join(root, 'a.py'), 'utf8')).toBe('class A:\n    def f(self):\n        return 1\n\n    def g(self):\n        return 2\n');
  });

  test('indentation-tolerant match still refuses ambiguity', async () => {
    const root = makeRepo({ 'a.js': 'if (a) {\n  go();\n}\nif (b) {\n    go();\n}\n' });
    await expect(editTool.run({ path: 'a.js', old: '\tgo();', new: 'stop();' }, makeCtx(root))).rejects.toThrow('2 places');
  });

  test('not found shows the nearest lines of the file', async () => {
    const root = makeRepo({ 'math.js': 'export function add(a, b) {\n  return a - b;\n}\n' });
    const err = await editTool.run({ path: 'math.js', old: 'return a-b;', new: 'x' }, makeCtx(root)).catch((e: Error) => e);
    expect(String(err)).toContain('not found');
    expect(String(err)).toContain('Nearest lines');
    expect(String(err)).toContain('2|  return a - b;');
  });

  test('does not expand $ patterns in the replacement', async () => {
    const root = makeRepo({ 'a.js': 'X\n' });
    await editTool.run({ path: 'a.js', old: 'X', new: "'$&'" }, makeCtx(root));
    expect(readFileSync(join(root, 'a.js'), 'utf8')).toBe("'$&'\n");
  });
});

describe('write, glob, grep', () => {
  test('write creates parent directories', async () => {
    const root = makeRepo({ 'a.txt': 'a' });
    const ctx = makeCtx(root);
    await writeTool.run({ path: 'src/new/b.ts', content: 'export {}\n' }, ctx);
    expect(existsSync(join(root, 'src/new/b.ts'))).toBe(true);
    expect(ctx.edits).toEqual([{ path: 'src/new/b.ts', ok: true }]);
  });

  test('glob matches repo-relative paths', async () => {
    const root = makeRepo({ 'src/a.ts': '', 'src/b.js': '', 'node_modules/x.ts': '' });
    expect(await globTool.run({ pattern: '**/*.ts' }, makeCtx(root))).toBe('src/a.ts');
  });

  test('grep returns file:line hits and skips binary files', async () => {
    const root = makeRepo({ 'a.py': 'def add():\n    pass\n', 'b.py': 'add = 1\n' });
    writeFileSync(join(root, 'bin.dat'), Buffer.from([0x61, 0x64, 0x64, 0x00]));
    const out = await grepTool.run({ pattern: 'add' }, makeCtx(root));
    expect(out.split('\n')).toEqual(['a.py:1:def add():', 'b.py:1:add = 1']);
  });

  test('grep: ignore_case, glob on names or paths, context lines with separators, files_only counts', async () => {
    const root = makeRepo({
      'pkg/a.py': 'x = 1\nclass Foo:\n    pass\ny = 2\nz = 3\nw = 4\nfoo = Foo()\n',
      'pkg/b.js': 'const FOO = 1;\n',
      'other/c.py': 'Foo\n',
    });
    const ctx = makeCtx(root);
    expect(await grepTool.run({ pattern: 'foo', ignore_case: true, glob: '*.py', files_only: true }, ctx)).toBe('other/c.py: 1\npkg/a.py: 2');
    expect(await grepTool.run({ pattern: 'Foo', glob: 'pkg/**/*.py' }, ctx)).toBe('pkg/a.py:2:class Foo:\npkg/a.py:7:foo = Foo()');
    expect((await grepTool.run({ pattern: 'Foo', path: 'pkg', glob: '*.py', context: 1 }, ctx)).split('\n')).toEqual([
      'pkg/a.py:1-x = 1',
      'pkg/a.py:2:class Foo:',
      'pkg/a.py:3-    pass',
      '--',
      'pkg/a.py:6-w = 4',
      'pkg/a.py:7:foo = Foo()',
    ]);
  });

describe('edits that change nothing', () => {
  test('a write with the content the file already has is rejected, so the model stops rewriting blindly', async () => {
    const root = makeRepo({ 'a.js': 'x = 1\n' });
    const ctx = makeCtx(root);
    await expect(writeTool.run({ path: 'a.js', content: 'x = 1\n' }, ctx)).rejects.toThrow('no change');
    expect(ctx.edits).toEqual([{ path: 'a.js', ok: false, reason: expect.stringContaining('no change') }]);
  });

  test('an edit whose new text equals the old text is rejected', async () => {
    const root = makeRepo({ 'a.js': 'x = 1\n' });
    await expect(editTool.run({ path: 'a.js', old: 'x = 1', new: 'x = 1' }, makeCtx(root))).rejects.toThrow('new is identical to old');
  });
});
});

// anyio, 27B: after its history was thinned the model wrote an edit whose new text ended in the harness's own
// "characters elided" note. The edit was applied, and the Trio backend no longer imported.
describe('a copied shortening note never reaches a file', () => {
  const NOTE = '[... 395 characters elided by the harness; the file on disk is the current version, read it again if you need it ...]';

  test('write and edit refuse it and leave the file alone', async () => {
    const root = makeRepo({ 'a.py': 'x = 1\ny = 2\n' });
    const ctx = makeCtx(root);
    await expect(editTool.run({ path: 'a.py', old: 'y = 2', new: `if x:\n${NOTE}` }, ctx)).rejects.toThrow('in full');
    await expect(writeTool.run({ path: 'a.py', content: `x = 1\n${NOTE}\n` }, ctx)).rejects.toThrow('in full');
    await expect(writeTool.run({ path: 'new.py', content: NOTE }, ctx)).rejects.toThrow('in full');
    expect(readFileSync(join(root, 'a.py'), 'utf8')).toBe('x = 1\ny = 2\n');
    expect(existsSync(join(root, 'new.py'))).toBe(false);
    expect(ctx.edits.map((e) => e.ok)).toEqual([false, false, false]);
  });

  test('an edit may still take a note out of a file, or keep one that was there', async () => {
    const root = makeRepo({ 'a.py': `x = 1\n${NOTE}\ny = 2\n` });
    const ctx = makeCtx(root);
    await editTool.run({ path: 'a.py', old: `${NOTE}\ny = 2`, new: `${NOTE}\ny = 3` }, ctx);
    await editTool.run({ path: 'a.py', old: `${NOTE}\n`, new: '' }, ctx);
    expect(readFileSync(join(root, 'a.py'), 'utf8')).toBe('x = 1\ny = 3\n');
  });

  test('code that builds such a note is not one', async () => {
    const root = makeRepo({});
    const code = 'const note = `[... ${n} characters elided by the harness ...]`;\n';
    await writeTool.run({ path: 'a.ts', content: code }, makeCtx(root));
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe(code);
  });

  test('every note pruneHistory leaves behind is recognised', () => {
    const long = 'x'.repeat(5000);
    const msgs: Message[] = [
      { role: 'system', content: 's' },
      { role: 'user', content: 'u' },
      { role: 'assistant', content: long, toolCalls: [{ id: '1', name: 'write', args: { path: 'a', content: long } }] },
      { role: 'tool', toolCallId: '1', content: long },
    ];
    const [, , a, t] = pruneHistory(msgs, 0);
    expect(copiedNote(a!.content)).toBe(true);
    expect(copiedNote(String((a as { toolCalls: { args: Record<string, unknown> }[] }).toolCalls[0]!.args.content))).toBe(true);
    expect(copiedNote(t!.content)).toBe(true);
  });
});
