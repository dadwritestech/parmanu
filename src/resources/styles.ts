import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { type Env, settingsHome } from '../config/settings';
import { parseFrontmatter } from '../context/files';

/** How the model answers: text added to the system prompt. The default style adds nothing. */
export interface OutputStyle {
  name: string;
  description: string;
  text: string;
  source: string;
}

export const BUILTIN_STYLES: OutputStyle[] = [
  { name: 'default', description: 'short answers that get the work done', text: '', source: 'built-in' },
  {
    name: 'explanatory',
    description: 'does the work and explains the choices and the code around it',
    source: 'built-in',
    text: [
      'Besides doing the task, help the user understand the code.',
      'Before and after a change, add a short "Why:" note of two or three points: what in this codebase led to the choice,',
      'which other way was possible and why it lost. Keep the notes about this code, not general programming.',
    ].join(' '),
  },
  {
    name: 'learning',
    description: 'leaves small, meaningful pieces for you to write (TODO(human))',
    source: 'built-in',
    text: [
      'The user wants to learn by writing some of the code.',
      'Do the scaffolding yourself, but when a piece of 2 to 10 lines holds a real decision (a rule, a check, an algorithm),',
      'leave it as a TODO(human) comment in the file, say in one line what it should do and why it matters,',
      'and stop so the user can write it. At most one TODO(human) at a time. Explain your choices briefly as you go.',
    ].join(' '),
  },
];

/** Built-in styles, then <name>.md files from .anu/output-styles, .claude/output-styles, ~/.anu and ~/.claude. */
export function discoverStyles(root: string, env: Env, home = homedir()): OutputStyle[] {
  const out = [...BUILTIN_STYLES];
  const dirs = [
    join(root, '.anu', 'output-styles'),
    join(root, '.claude', 'output-styles'),
    join(settingsHome(env), 'output-styles'),
    join(home, '.claude', 'output-styles'),
  ];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.md')).sort()) {
      const path = join(dir, f);
      const { data, body } = parseFrontmatter(readFileSync(path, 'utf8'));
      const name = (data.name || basename(f, '.md')).trim();
      if (out.some((s) => s.name.toLowerCase() === name.toLowerCase())) continue;
      out.push({ name, description: data.description ?? '', text: body.trim(), source: path });
    }
  }
  return out;
}

export const findStyle = (styles: OutputStyle[], name: string): OutputStyle | undefined =>
  styles.find((s) => s.name.toLowerCase() === name.trim().toLowerCase());

/** The text added to the system prompt; empty for the default style. */
export const styleSection = (s: OutputStyle | undefined): string => (s?.text ? `# Output style: ${s.name}\n${s.text}` : '');
