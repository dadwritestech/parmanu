// docs/cli.md is written from src/cli-options.ts; these fail when the docs fall behind the code.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cliReference, COMMANDS, OPTION_DOCS, OPTIONS } from '../src/cli-options';

const repo = join(import.meta.dir, '..');
const read = (p: string) => readFileSync(join(repo, p), 'utf8').replace(/\r\n/g, '\n');

test('docs/cli.md is current (run bun run docs:cli)', () => {
  expect(read('docs/cli.md')).toBe(cliReference());
});

test('every flag has a description, and string flags name their value', () => {
  for (const [name, o] of Object.entries(OPTIONS)) {
    const d = OPTION_DOCS[name as keyof typeof OPTIONS];
    expect(d?.help.length, name).toBeGreaterThan(8);
    if (o.type === 'string') expect(d.arg, name).toBeTruthy();
  }
});

test('every subcommand cli.ts dispatches on is in the reference', () => {
  const cli = read('src/cli.ts');
  const dispatched = [...cli.matchAll(/argv\[0\] === '([\w-]+)'/g)].map((m) => m[1]!);
  const pkg = read('src/packages/cli.ts');
  const packageCmds = pkg.match(/PACKAGE_COMMANDS[^=]*=\s*\[([^\]]*)\]/)?.[1]?.match(/[\w-]+/g) ?? [];
  const listed = COMMANDS.map(([u]) => u).join('\n');
  for (const c of [...dispatched, ...packageCmds, 'run', 'resume', 'ledger']) expect(listed, c).toContain(`anu ${c}`);
});

test('every ANU_ variable the source reads is documented', () => {
  const files = (dir: string): string[] =>
    readdirSync(join(repo, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [join(dir, e.name)] : []);
  const vars = new Set(files('src').flatMap((f) => read(f).match(/\bANU_[A-Z0-9_]+/g) ?? []));
  vars.delete('ANU_CLI'); // a constant in src/eval/configs.ts, not a variable
  const docs = ['README.md', 'docs/eval/README.md', ...readdirSync(join(repo, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)]
    .map(read).join('\n');
  expect([...vars].filter((v) => !docs.includes(v)).sort()).toEqual([]);
});
