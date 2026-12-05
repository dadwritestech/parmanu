#!/usr/bin/env node
// create-parmanu-package: writes a parmanu package with one skill, extension, theme or hook, a README and a test.
//   npm create parmanu-package my-kit -- --kind extension
//   bunx create-parmanu-package my-kit --kind skill
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KINDS = ['skill', 'extension', 'theme', 'hook'];

const USAGE = `Usage: create-parmanu-package <dir> [--kind ${KINDS.join('|')}] [--name <npm name>]
Writes <dir> with package.json, README.md, the resource and a test (bun test).`;

const lines = (...l) => `${l.join('\n')}\n`;

const SKILL_TEST = (short) =>
  lines(
    "import { expect, test } from 'bun:test';",
    "import { readFileSync } from 'node:fs';",
    '',
    "test('the skill has a name and a description', () => {",
    `  const text = readFileSync(new URL('./skills/${short}/SKILL.md', import.meta.url), 'utf8');`,
    "  const front = text.match(/^---\\r?\\n([\\s\\S]*?)\\r?\\n---/)?.[1] ?? '';",
    '  expect(front).toMatch(/^name: \\S+/m);',
    '  expect(front).toMatch(/^description: .{10,}/m);',
    '});',
  );

const EXTENSION = (short) =>
  lines(
    '// A parmanu extension (docs: https://parmanu.dev/docs/extensions).',
    '',
    'export interface Api {',
    "  on(event: 'tool_call', handler: (e: { name: string; args: Record<string, unknown> }) => { block: string } | undefined): void;",
    '  registerCommand(name: string, cmd: { description: string; run(arg: string): void }): void;',
    '  notify(text: string): void;',
    '}',
    '',
    'export default function (parmanu: Api) {',
    '  let calls = 0;',
    "  parmanu.on('tool_call', (e) => {",
    '    calls++;',
    "    if (e.name === 'bash' && /\\bnpm publish\\b/.test(String(e.args.cmd ?? e.args.command ?? ''))) return { block: 'publishing is for a person to do' };",
    '    return undefined;',
    '  });',
    `  parmanu.registerCommand('${short}', {`,
    `    description: 'how many tool calls ${short} has seen',`,
    '    run: () => parmanu.notify(`${calls} tool calls so far`),',
    '  });',
    '}',
  );

const EXTENSION_TEST = (short) =>
  lines(
    "import { expect, test } from 'bun:test';",
    `import ext, { type Api } from './extensions/${short}';`,
    '',
    "test('blocks npm publish, lets the rest through, and counts calls', () => {",
    "  let handler: Parameters<Api['on']>[1] = () => undefined;",
    '  const notes: string[] = [];',
    '  const cmds = new Map<string, () => void>();',
    "  ext({ on: (_e, h) => (handler = h), registerCommand: (n, c) => cmds.set(n, () => c.run('')), notify: (t) => notes.push(t) });",
    "  expect(handler({ name: 'bash', args: { cmd: 'npm publish' } })?.block).toContain('person');",
    "  expect(handler({ name: 'bash', args: { cmd: 'npm test' } })).toBeUndefined();",
    `  cmds.get('${short}')!();`,
    "  expect(notes).toEqual(['2 tool calls so far']);",
    '});',
  );

const THEME_TEST = (short) =>
  lines(
    "import { expect, test } from 'bun:test';",
    "import { readFileSync } from 'node:fs';",
    '',
    "const COLOURS = ['ink', 'ink2', 'ink3', 'paper', 'slip', 'rule', 'cite', 'highlight', 'highlightTint', 'void', 'pass'];",
    '',
    "test('every colour is #rrggbb and a name parmanu knows', () => {",
    `  const t = JSON.parse(readFileSync(new URL('./themes/${short}.json', import.meta.url), 'utf8'));`,
    "  expect(['light', 'dark', undefined]).toContain(t.base);",
    '  for (const [k, v] of Object.entries(t.colors)) {',
    '    expect(COLOURS).toContain(k);',
    '    expect(v).toMatch(/^#[0-9a-f]{6}$/i);',
    '  }',
    '});',
  );

const HOOK_SCRIPT = lines(
  "// A PreToolUse hook (Claude Code's protocol): the call arrives as JSON on stdin; exit 2 blocks it, stderr says why.",
  "let input = '';",
  'for await (const chunk of process.stdin) input += chunk;',
  "const { tool_input = {} } = JSON.parse(input || '{}');",
  "const cmd = String(tool_input.cmd ?? tool_input.command ?? '');",
  'if (/\\bnpm publish\\b/.test(cmd)) {',
  "  process.stderr.write('publishing is for a person to do');",
  '  process.exit(2);',
  '}',
);

const HOOK_TEST = lines(
  "import { expect, test } from 'bun:test';",
  "import { fileURLToPath } from 'node:url';",
  '',
  "const script = fileURLToPath(new URL('./hooks/check.mjs', import.meta.url));",
  'const run = async (cmd: string) => {',
  "  const p = Bun.spawn(['node', script], { stdin: new Blob([JSON.stringify({ tool_name: 'Bash', tool_input: { cmd } })]), stderr: 'pipe' });",
  '  return { code: await p.exited, err: await new Response(p.stderr).text() };',
  '};',
  '',
  "test('exit 2 blocks npm publish; other commands pass', async () => {",
  "  expect(await run('npm publish')).toEqual({ code: 2, err: 'publishing is for a person to do' });",
  "  expect((await run('npm test')).code).toBe(0);",
  '});',
);

/** The files of a new package, as { relative path: text }. */
export function files(kind, pkgName) {
  const short = (pkgName.split('/').pop() ?? '').replace(/[^\w-]+/g, '-').toLowerCase() || 'my-package';
  const folder = { skill: 'skills', extension: 'extensions', theme: 'themes', hook: 'hooks' }[kind];
  const pkg = {
    name: pkgName,
    version: '0.1.0',
    description: `A parmanu ${kind}.`,
    type: 'module',
    keywords: ['parmanu-package', 'parmanu', kind],
    license: 'MIT',
    // hooks/hooks.json is found by its place; the other kinds name their folder.
    ...(kind === 'hook' ? {} : { parmanu: { [folder]: [`./${folder}`] } }),
    files: [`${folder}/`, 'README.md'],
    scripts: { test: 'bun test' },
  };
  const readme = (what) =>
    lines(
      `# ${pkgName}`,
      '',
      what,
      '',
      '```sh',
      `anu install ./${short}      # while you work on it`,
      `anu install npm:${pkgName}   # once it is published`,
      '```',
      '',
      'Run `bun test` before you publish (`npm publish --access public`).',
    );
  const out = { 'package.json': `${JSON.stringify(pkg, null, 2)}\n` };
  if (kind === 'skill') {
    out[`skills/${short}/SKILL.md`] = lines(
      '---',
      `name: ${short}`,
      'description: When to use this skill, in one line. parmanu shows it to the model, which loads the skill when it applies.',
      '---',
      '',
      `# ${short}`,
      '',
      '1. Run the project check command before editing.',
      '2. Read the first error and fix it.',
      '3. Run the tests and report what still fails.',
    );
    out['skill.test.ts'] = SKILL_TEST(short);
    out['README.md'] = readme(`A parmanu skill. Edit \`skills/${short}/SKILL.md\`; \`/skills\` in the chat lists it.`);
  } else if (kind === 'extension') {
    out[`extensions/${short}.ts`] = EXTENSION(short);
    out['extension.test.ts'] = EXTENSION_TEST(short);
    out['README.md'] = readme(`A parmanu extension. Edit \`extensions/${short}.ts\`; \`/hooks\` in the chat lists what loaded.`);
  } else if (kind === 'theme') {
    out[`themes/${short}.json`] = `${JSON.stringify({ base: 'dark', colors: { ink: '#e8e2d4', paper: '#14120f', cite: '#d9a441', highlight: '#c8553d', pass: '#7fa36b' } }, null, 2)}\n`;
    out['theme.test.ts'] = THEME_TEST(short);
    out['README.md'] = readme(`A parmanu theme. Install it, then set \`ANU_THEME=${short}\` (or \`/settings set env.ANU_THEME ${short}\`).`);
  } else {
    const hooks = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node ${CLAUDE_PLUGIN_ROOT}/hooks/check.mjs', timeout: 10 }] }] } };
    out['hooks/hooks.json'] = `${JSON.stringify(hooks, null, 2)}\n`;
    out['hooks/check.mjs'] = HOOK_SCRIPT;
    out['hook.test.ts'] = HOOK_TEST;
    out['README.md'] = readme("A parmanu hook package in Claude Code's hook format (`hooks/hooks.json`).");
  }
  return out;
}

/** Runs the command line; returns the exit code. */
export function main(argv, log = console.log, err = console.error) {
  const args = [...argv];
  const take = (flag) => {
    const i = args.indexOf(flag);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  if (args.includes('-h') || args.includes('--help')) {
    log(USAGE);
    return 0;
  }
  const kind = take('--kind') ?? 'extension';
  const name = take('--name');
  const dir = args[0];
  if (!dir || !KINDS.includes(kind)) {
    err(USAGE);
    return 1;
  }
  const root = resolve(dir);
  if (existsSync(root) && readdirSync(root).length) {
    err(`${root} is not empty; pick a new folder`);
    return 1;
  }
  for (const [rel, text] of Object.entries(files(kind, name ?? basename(root)))) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  log(`wrote a parmanu ${kind} package in ${root}\nnext: cd ${dir} && bun test && anu install .`);
  return 0;
}

// Run as a command (npm's bin shim may be a symlink, so compare real paths), not when imported.
const self = fileURLToPath(import.meta.url);
const invoked = process.argv[1] ? (() => { try { return realpathSync(process.argv[1]); } catch { return ''; } })() : '';
if (invoked === realpathSync(self)) process.exitCode = main(process.argv.slice(2));
