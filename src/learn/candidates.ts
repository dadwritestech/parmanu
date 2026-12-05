import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter } from '../context/files';
import { type Lesson, type LessonKind, mine } from './mine';

/** The skill each kind of lesson goes in. */
export const KINDS: Record<LessonKind, { name: string; description: string; intro: string }> = {
  check: {
    name: 'learned-checks',
    description: 'How to check changes in this project, learned from past sessions',
    intro: 'These commands checked changes in this project in past sessions:',
  },
  fix: {
    name: 'learned-command-fixes',
    description: 'Commands that fail in this project and what works instead, learned from past sessions',
    intro: 'These commands failed in past sessions, and the next command worked:',
  },
  library: {
    name: 'learned-library-notes',
    description: 'Library names that do not exist in this project and what is there instead, learned from past sessions',
    intro: 'Past sessions used these names, which the installed libraries do not have:',
  },
  refused: {
    name: 'learned-refused-commands',
    description: 'Commands the user refused in this project; do not run them',
    intro: 'The user refused these commands in past sessions:',
  },
  answer: {
    name: 'learned-answers',
    description: "The user's answers to questions asked in past sessions in this project",
    intro: 'The user already answered these questions:',
  },
};

export interface Candidate {
  name: string;
  description: string;
  lessons: Lesson[];
  /** Lessons not yet in the approved skill. */
  fresh: number;
  text: string;
}

/** Lesson keys the user approved or rejected, so they are not proposed again. */
export interface LearnState {
  approved: string[];
  rejected: string[];
}

export const learnedDir = (root: string) => join(root, '.anu', 'learned');
const statePath = (root: string) => join(learnedDir(root), 'state.json');

export function readState(root: string): LearnState {
  try {
    const s = JSON.parse(readFileSync(statePath(root), 'utf8')) as Partial<LearnState>;
    return { approved: s.approved ?? [], rejected: s.rejected ?? [] };
  } catch {
    return { approved: [], rejected: [] };
  }
}

function writeState(root: string, s: LearnState): void {
  mkdirSync(learnedDir(root), { recursive: true });
  writeFileSync(statePath(root), `${JSON.stringify(s, null, 2)}\n`);
}

export function skillText(name: string, description: string, intro: string, lessons: Lesson[]): string {
  const sources = lessons.flatMap((l) => l.sources.map((s) => `- ${s.run} ledger.jsonl:${s.line}: ${s.quote}`));
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    '---',
    '',
    intro,
    '',
    ...lessons.map((l) => `- ${l.text}`),
    '',
    '## Sources',
    '',
    ...sources,
    '',
  ].join('\n');
}

/** One candidate per kind with at least one lesson the user has not approved; rejected lessons are left out. */
export function candidates(lessons: Lesson[], state: LearnState): Candidate[] {
  const out: Candidate[] = [];
  for (const [kind, k] of Object.entries(KINDS) as Array<[LessonKind, (typeof KINDS)[LessonKind]]>) {
    const kept = lessons.filter((l) => l.kind === kind && !state.rejected.includes(l.key));
    const fresh = kept.filter((l) => !state.approved.includes(l.key)).length;
    if (!fresh) continue;
    out.push({ name: k.name, description: k.description, lessons: kept, fresh, text: skillText(k.name, k.description, k.intro, kept) });
  }
  return out;
}

/** Mines the ledgers and rewrites .anu/learned/<name>/ with the candidates; old candidates go. */
export function learn(root: string): Candidate[] {
  const cands = candidates(mine(root), readState(root));
  const dir = learnedDir(root);
  if (existsSync(dir)) {
    for (const d of readdirSync(dir)) if (!cands.some((c) => c.name === d) && existsSync(join(dir, d, 'SKILL.md'))) rmSync(join(dir, d), { recursive: true });
  }
  for (const c of cands) {
    mkdirSync(join(dir, c.name), { recursive: true });
    writeFileSync(join(dir, c.name, 'SKILL.md'), c.text);
    writeFileSync(join(dir, c.name, 'lessons.json'), `${JSON.stringify(c.lessons.map((l) => l.key))}\n`);
  }
  return cands;
}

export interface Pending {
  name: string;
  description: string;
  path: string;
}

/** The candidates waiting in .anu/learned. */
export function pending(root: string): Pending[] {
  const dir = learnedDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .filter((d) => existsSync(join(dir, d, 'SKILL.md')))
    .map((d) => {
      const path = join(dir, d, 'SKILL.md');
      return { name: d, description: parseFrontmatter(readFileSync(path, 'utf8')).data.description ?? '', path };
    });
}

function keysOf(root: string, name: string): string[] {
  const p = join(learnedDir(root), name, 'lessons.json');
  if (!existsSync(join(learnedDir(root), name, 'SKILL.md'))) throw new Error(`No learned skill "${name}". Run anu learn first.`);
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as string[]) : [];
}

/** Moves a candidate to .anu/skills/<name>/SKILL.md (replacing an older one); returns that path. */
export function approve(root: string, name: string): string {
  const keys = keysOf(root, name);
  const from = join(learnedDir(root), name);
  const to = join(root, '.anu', 'skills', name);
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, 'SKILL.md'), readFileSync(join(from, 'SKILL.md'), 'utf8'));
  rmSync(from, { recursive: true });
  const s = readState(root);
  writeState(root, { ...s, approved: [...new Set([...s.approved, ...keys])] });
  return join(to, 'SKILL.md');
}

/** Drops a candidate; its lessons are not proposed again. */
export function reject(root: string, name: string): void {
  const keys = keysOf(root, name);
  rmSync(join(learnedDir(root), name), { recursive: true });
  const s = readState(root);
  writeState(root, { ...s, rejected: [...new Set([...s.rejected, ...keys])] });
}

/** Runs learn(); returns how many lessons it found that were not waiting in .anu/learned before. */
export function learnNew(root: string): number {
  const dir = learnedDir(root);
  const waiting = existsSync(dir) ? readdirSync(dir).filter((d) => existsSync(join(dir, d, 'SKILL.md'))) : [];
  const before = new Set(waiting.flatMap((d) => keysOf(root, d)));
  return learn(root)
    .flatMap((c) => c.lessons)
    .filter((l) => !before.has(l.key)).length;
}
