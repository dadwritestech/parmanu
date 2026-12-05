import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export const LANGS = ['cpp', 'go', 'java', 'javascript', 'python', 'rust'] as const;
export type Lang = (typeof LANGS)[number];

export interface Exercise {
  lang: Lang;
  name: string;
  /** "<lang>/<name>": the result key and the input to the split hash. */
  id: string;
  dir: string;
  /** Files the agent is asked to change, relative to dir, with forward slashes. */
  solution: string[];
  test: string[];
  example: string[];
}

/** Aider's harness never offers these as solution files. */
const NEVER_SOLUTION = new Set(['CMakeLists.txt', 'Cargo.toml']);

interface MetaConfig {
  files?: { solution?: string[]; test?: string[]; example?: string[] };
}

export function loadExercise(benchRoot: string, lang: Lang, name: string): Exercise {
  const dir = join(benchRoot, lang, 'exercises', 'practice', name);
  const meta = JSON.parse(readFileSync(join(dir, '.meta', 'config.json'), 'utf8')) as MetaConfig;
  const test = meta.files?.test ?? [];
  const example = meta.files?.example ?? [];
  const solution = (meta.files?.solution ?? []).filter(
    (f) =>
      !NEVER_SOLUTION.has(basename(f)) &&
      !test.includes(f) &&
      !example.includes(f) &&
      !f.startsWith('.meta/') &&
      !f.startsWith('.docs/') &&
      existsSync(join(dir, f)),
  );
  return { lang, name, id: `${lang}/${name}`, dir, solution, test, example };
}

export function listExercises(benchRoot: string): Exercise[] {
  const out: Exercise[] = [];
  for (const lang of LANGS) {
    const practice = join(benchRoot, lang, 'exercises', 'practice');
    if (!existsSync(practice)) continue;
    for (const name of readdirSync(practice).sort()) {
      if (existsSync(join(practice, name, '.meta', 'config.json'))) out.push(loadExercise(benchRoot, lang, name));
    }
  }
  return out;
}

const readIf = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : '');

const ADDENDUM = `
####

Use the above instructions to modify the supplied files: {file_list}
Don't change the names of existing functions or classes, as they may be referenced from other code like unit tests, etc.
Only use standard libraries, don't suggest installing any packages.
`;

/** The exact prompt aider's benchmark sends: docs, then the addendum naming the solution files by basename. */
export function buildPrompt(ex: Exercise): string {
  const docs = join(ex.dir, '.docs');
  const text = readIf(join(docs, 'introduction.md')) + readIf(join(docs, 'instructions.md')) + readIf(join(docs, 'instructions.append.md'));
  const fileList = ex.solution.map((f) => basename(f)).join(' ');
  return text + ADDENDUM.replace('{file_list}', fileList);
}
