import type { Finding, LibIndex } from './index';
import { formatFinding } from './index';

/** A name a compiler or runtime said it could not find, and where it looked. */
export interface Miss {
  lang: string;
  /** Where the name was looked for: a package, class, crate, module, or a pseudo-container (`(modules)`). */
  container?: string;
  /** A type whose containers must be found first (`Observable`, `Vec`, `str`). */
  type?: string;
  /** A full path to resolve, closest known container first (`rand::thread_rngg`). */
  path?: string;
  name: string;
  /** The compiler's line, quoted in the hint. */
  quote: string;
  /** The name exists but was called wrong: list its overloads instead of nearest names. */
  overloads?: boolean;
}

const MAX_HINTS = 3;
const MAX_CHARS = 1200;
const BUDGET_MS = 20_000;

const gen = (t: string) => t.replace(/<.*$/, '').trim();

/** Every missing-symbol error in a check's output, deduplicated, in order of appearance. */
export function findMisses(output: string): Miss[] {
  const out: Miss[] = [];
  const add = (m: Miss) => {
    if (!out.some((o) => o.lang === m.lang && o.name === m.name && o.container === m.container && o.type === m.type && o.path === m.path)) out.push(m);
  };
  const lines = output.split('\n').map((l) => l.replace(/\r$/, ''));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m: RegExpMatchArray | null;

    // ---- Java (javac via gradle or maven)
    if (/error: cannot find symbol/.test(l)) {
      const block = lines.slice(i + 1, i + 7).join('\n');
      const sym = block.match(/symbol:\s+(class|method|variable)\s+([\w$]+)/);
      const loc = block.match(/location:\s+(package|class|interface|variable \w+ of type)\s+([\w.$]+(?:<[^\n]*>)?)/);
      if (sym) {
        const quote = `${l.trim()} — symbol: ${sym[1]} ${sym[2]}${loc ? `, location: ${loc[1]} ${loc[2]}` : ''}`;
        if (loc?.[1] === 'package') add({ lang: 'java', container: loc[2], name: sym[2], quote });
        else if (sym[1] === 'class') add({ lang: 'java', container: '(classes)', name: sym[2], quote });
        else if (loc && sym[1] === 'method') {
          const t = gen(loc[2]);
          if (t.includes('.')) add({ lang: 'java', container: t, name: sym[2], quote });
          else add({ lang: 'java', type: t, name: sym[2], quote });
        }
      }
      continue;
    }
    if ((m = l.match(/error: package ([\w.]+) does not exist/))) {
      add({ lang: 'java', container: '(packages)', name: m[1], quote: l.trim() });
      continue;
    }
    if ((m = l.match(/error: no suitable (?:method|constructor) found for ([\w$]+)\(/))) {
      const block = lines.slice(i + 1, i + 12).join('\n');
      const owner = block.match(/(?:method|constructor) ([\w.$]+?)\.(?:<[^>]*>)?[\w$]+\(/);
      if (owner) {
        const t = gen(owner[1]);
        add({ lang: 'java', ...(t.includes('.') ? { container: t } : { type: t }), name: m[1], quote: l.trim(), overloads: true });
      }
      continue;
    }

    // ---- Rust
    if ((m = l.match(/^error\[E0432\]: unresolved import `([\w:]+)`/))) {
      add({ lang: 'rust', path: m[1], name: m[1].split('::').pop()!, quote: l.trim() });
      continue;
    }
    if ((m = l.match(/^error\[E0433\]: failed to resolve: (?:could not find `(\w+)` in `([\w:]+)`|use of undeclared crate or module `(\w+)`)/))) {
      if (m[1]) add({ lang: 'rust', path: `${m[2]}::${m[1]}`, name: m[1], quote: l.trim() });
      else add({ lang: 'rust', container: '(crates)', name: m[3], quote: l.trim() });
      continue;
    }
    if ((m = l.match(/^error\[E04(?:25|12|23|22)\]: cannot find (?:\w+ )+`(\w+)` in (?:crate|module) `([\w:]+)`/))) {
      add({ lang: 'rust', path: `${m[2]}::${m[1]}`, name: m[1], quote: l.trim() });
      continue;
    }
    if ((m = l.match(/^error\[E0599\]: no (?:method|function or associated item|associated item) named `(\w+)` found for (?:struct|enum|trait|type|union|reference|mutable reference)? ?`&?(?:mut )?([\w:]+)/))) {
      add({ lang: 'rust', type: m[2].split('::').pop()!, name: m[1], quote: l.trim() });
      continue;
    }

    // ---- Go
    if ((m = l.match(/: undefined: (\w+)\.(\w+)\s*$/))) {
      add({ lang: 'go', type: m[1], name: m[2], quote: l.trim() });
      continue;
    }
    if ((m = l.match(/\(type \*?([\w./]+) has no field or method (\w+)/))) {
      add({ lang: 'go', type: m[1], name: m[2], quote: l.trim() });
      continue;
    }
    if ((m = l.match(/package ([\w./-]+) is not in std/))) {
      add({ lang: 'go', container: '(packages)', name: m[1], quote: l.trim() });
      continue;
    }

    // ---- Python
    if ((m = l.match(/ModuleNotFoundError: No module named '([\w.]+)'/))) {
      const p = m[1].split('.');
      if (p.length === 1) add({ lang: 'python', container: '(modules)', name: p[0], quote: l.trim() });
      else add({ lang: 'python', path: m[1], name: p.at(-1)!, quote: l.trim() });
      continue;
    }
    if ((m = l.match(/ImportError: cannot import name '(\w+)' from '([\w.]+)'/))) {
      add({ lang: 'python', container: m[2], name: m[1], quote: l.trim() });
      continue;
    }
    if ((m = l.match(/AttributeError: module '([\w.]+)' has no attribute '(\w+)'/))) {
      add({ lang: 'python', container: m[1], name: m[2], quote: l.trim() });
      continue;
    }
    if ((m = l.match(/AttributeError: '(str|list|dict|set|tuple|int|float|bytes|frozenset)' object has no attribute '(\w+)'/))) {
      add({ lang: 'python', container: `builtins.${m[1]}`, name: m[2], quote: l.trim() });
      continue;
    }

    // ---- JavaScript / TypeScript
    if ((m = l.match(/Cannot find module '([^'./][^']*)'/))) {
      const pkg = m[1].startsWith('@') ? m[1].split('/').slice(0, 2).join('/') : m[1].split('/')[0];
      add({ lang: 'javascript', container: '(packages)', name: pkg, quote: l.trim() });
      continue;
    }
    if ((m = l.match(/Module '"([^"]+)"' has no exported member '(\w+)'/)) || (m = l.match(/The requested module '([^']+)' does not provide an export named '(\w+)'/))) {
      add({ lang: 'javascript', container: m[1], name: m[2], quote: l.trim() });
      continue;
    }
    if ((m = l.match(/TypeError: (Math|JSON|Object|Array|Number|String|Promise|Reflect|Date)\.(\w+) is not a function/))) {
      add({ lang: 'javascript', container: m[1], name: m[2], quote: l.trim() });
      continue;
    }

    // ---- C++
    if ((m = l.match(/error: '(\w+)' is not a member of 'std'/)) || (m = l.match(/error: '(\w+)' in namespace 'std' does not name a (?:template )?type/))) {
      add({ lang: 'cpp', container: 'std', name: m[1], quote: l.trim() });
      continue;
    }
    if ((m = l.match(/fatal error: ([\w./+-]+): No such file or directory/))) {
      add({ lang: 'cpp', container: '(headers)', name: m[1], quote: l.trim() });
    }
  }
  return out;
}

export interface Hint {
  miss: Miss;
  finding: Finding;
  text: string;
}

/** Resolves one miss against the index; null when the index cannot say anything certain. */
export async function hintFor(lib: LibIndex, miss: Miss): Promise<Hint | null> {
  if (!lib.langs.includes(miss.lang) && lib.store.count(miss.lang) === 0) return null;
  let finding: Finding | null = null;
  if (miss.container === '(classes)') {
    // An unqualified class: the fix is an import when it exists somewhere; otherwise the index cannot know (the
    // class may be one the model has not written yet).
    const places = lib.containersNamed('java', miss.name);
    if (!places.length) return null;
    const text = `\`${miss.name}\` is not imported. It exists as ${places.slice(0, 3).map((p) => `\`${p}\``).join(', ')}; add \`import ${places[0]};\`.`;
    return { miss, finding: { lang: 'java', container: '(classes)', name: miss.name, status: 'found', rows: [], near: [], elsewhere: [] }, text };
  }
  if (miss.container === '(packages)' && miss.lang === 'java') {
    // Java packages are not rows; a package exists when some class lives in it.
    const pkgs = [...new Set(lib.store.packages('java').filter((p) => !p.includes('(')))];
    if (!pkgs.length || pkgs.includes(miss.name)) return null;
    const { nearest } = await import('./rank');
    const near = nearest(miss.name, pkgs, 5);
    if (!near.length) return null;
    finding = { lang: 'java', container: 'the installed packages', name: miss.name, status: 'missing', rows: [], near: near.map((n) => ({ name: n, rows: [] })), elsewhere: [] };
  } else if (miss.path) {
    const hit = await lib.checkPath(miss.lang, miss.path);
    if (hit && !hit.rest) finding = hit.finding;
  } else if (miss.type) {
    const go = miss.lang === 'go' && !miss.type.includes('.');
    // Go `undefined: strings.Foo` names a package by its last path segment; `has no field or method` names a type.
    const containers = go
      ? lib.store.inPkg('(packages)', 'go').map((r) => r.name).filter((p) => p === miss.type || p.endsWith(`/${miss.type}`))
      : lib.containersNamed(miss.lang, miss.type);
    for (const c of containers.slice(0, 3)) {
      const f = await lib.check(miss.lang, c, miss.name);
      if (f.status !== 'unknown') {
        finding = f;
        break;
      }
    }
  } else if (miss.container) {
    finding = await lib.check(miss.lang, miss.container, miss.name);
  }
  if (!finding || finding.status === 'unknown') return null;
  // A name that exists is only worth a hint when the error was about how it was called (its overloads).
  if (finding.status === 'found' && !miss.overloads) return null;
  const text = finding.status === 'found'
    ? `\`${miss.name}\` exists in ${finding.container} but no overload matched. Its real signatures:\n${finding.rows.slice(0, 12).map((r) => `  ${r.sig}`).join('\n')}`
    : formatFinding(finding);
  return text ? { miss, finding, text } : null;
}

/**
 * The library-index note for a check's output: one entry per missing symbol it reports (at most 3, 1200 characters),
 * or '' when there is nothing certain to say. Callers append it after the output; it never replaces any.
 */
export async function libraryNote(output: string, lib: LibIndex | undefined, opts: { onHint?: (h: Hint) => void } = {}): Promise<string> {
  if (!lib) return '';
  const misses = findMisses(output).slice(0, MAX_HINTS * 2);
  if (!misses.length) return '';
  const end = Date.now() + BUDGET_MS;
  const hints: Hint[] = [];
  for (const m of misses) {
    const left = end - Date.now();
    if (hints.length >= MAX_HINTS || left <= 0) break;
    const h = await Promise.race([hintFor(lib, m).catch(() => null), Bun.sleep(left).then(() => null)]);
    if (h) {
      hints.push(h);
      opts.onHint?.(h);
    }
  }
  if (!hints.length) return '';
  let note = hints.map((h) => `- ${h.miss.quote}\n${h.text}`).join('\n');
  if (note.length > MAX_CHARS) note = `${note.slice(0, MAX_CHARS)}\n...`;
  return `\n\n(Library index, from the installed dependencies:\n${note}\nUse names that exist; do not search the filesystem for them. \`lookup\` answers more.)`;
}

/** The output with its library-index note appended (unchanged when there is none). */
export async function enrich(output: string, lib: LibIndex | undefined, opts: { onHint?: (h: Hint) => void } = {}): Promise<string> {
  return output + (await libraryNote(output, lib, opts));
}

/** Logs a hint to the ledger so evals can count hints and whether they were followed. */
export const ledgerHint = (ledger: { append(t: string, d: unknown): void }, turn?: number) => (h: Hint) =>
  ledger.append('libindex_hint', {
    turn,
    lang: h.miss.lang,
    container: h.finding.container,
    name: h.miss.name,
    found: h.finding.status === 'found',
    suggestions: h.finding.near.map((n) => n.name),
  });
