import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type LessonKind = 'check' | 'fix' | 'library' | 'refused' | 'answer';

/** One ledger line a lesson came from. line is 1-based in <run>/ledger.jsonl. */
export interface Source {
  run: string;
  line: number;
  quote: string;
}

export interface Lesson {
  kind: LessonKind;
  /** Stable across mining runs; approvals and rejections are kept by key. */
  key: string;
  text: string;
  sources: Source[];
}

/** A ledger record with where it is. */
export interface Rec {
  run: string;
  line: number;
  r: Record<string, unknown>;
}

/** A lesson needs this many different runs; one odd session teaches nothing. */
export const MIN_RUNS = 2;

const ENV_ERROR = /command not found|no module named|not recognized as|cannot find module|is not installed|no such file or directory/i;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const oneLine = (s: string, n = 100) => {
  const l = s.replace(/\s+/g, ' ').trim();
  return l.length > n ? `${l.slice(0, n - 1)}…` : l;
};
const head2 = (cmd: string) => cmd.trim().split(/\s+/).slice(0, 2).join(' ');
const samePath = (a: string, b: string) => {
  const n = (p: string) => p.replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return n(a) === n(b);
};
/** A check run as `cd <root> && X` is the check `X`. */
const checkCmd = (cmd: string, root: string) => {
  const m = /^cd\s+("[^"]+"|'[^']+'|\S+)\s*&&\s*(.+)$/s.exec(cmd.trim());
  return m && samePath(m[1]!, root) ? m[2]!.trim() : cmd.trim();
};

/** The runs under <root>/.anu/runs, oldest first, each its ledger's records. Bad lines are skipped. */
export function readLedgers(root: string): Rec[][] {
  const dir = join(root, '.anu', 'runs');
  if (!existsSync(dir)) return [];
  const out: Rec[][] = [];
  for (const run of readdirSync(dir).sort()) {
    const path = join(dir, run, 'ledger.jsonl');
    if (!existsSync(path)) continue;
    const recs: Rec[] = [];
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((text, i) => {
        if (!text.trim()) return;
        try {
          recs.push({ run, line: i + 1, r: JSON.parse(text) as Record<string, unknown> });
        } catch {
          // a torn last line from a killed run
        }
      });
    out.push(recs);
  }
  return out;
}

/** A bash call's exit code, from its output's first line ("exit code N"). */
function exitOf(r: Record<string, unknown>): number | null {
  const m = /^exit code (\d+)/.exec(str(r.output));
  return m ? Number(m[1]) : null;
}

const bashCmd = (r: Record<string, unknown>) => (r.t === 'tool_call' && r.name === 'bash' ? str((r.args as Record<string, unknown> | undefined)?.cmd) : '');

/** The lessons in one run, before they are counted across runs. */
function lessonsOf(recs: Rec[], root: string): Lesson[] {
  const out: Lesson[] = [];
  const add = (kind: LessonKind, key: string, text: string, src: Rec, quote: string) =>
    out.push({ kind, key: `${kind}:${key}`, text, sources: [{ run: src.run, line: src.line, quote: oneLine(quote) }] });
  for (let i = 0; i < recs.length; i++) {
    const { r } = recs[i]!;
    if (r.t === 'check' && r.code === 0 && str(r.cmd)) {
      const c = checkCmd(str(r.cmd), root);
      add('check', c, `Check changes with \`${c}\`.`, recs[i]!, `check \`${str(r.cmd)}\` exit 0`);
    }
    const cmd = bashCmd(r);
    const code = exitOf(r);
    if (cmd && code !== null && code !== 0) {
      const err = str(r.output).split('\n').slice(1).find((l) => ENV_ERROR.test(l));
      const next = recs.slice(i + 1).find((x) => bashCmd(x.r));
      if (err && next && exitOf(next.r) === 0 && head2(bashCmd(next.r)) !== head2(cmd)) {
        const fix = bashCmd(next.r);
        // keyed by the failing command alone, so the newest working alternative wins
        add('fix', head2(cmd), `\`${head2(cmd)}\` fails here (${oneLine(err, 60)}); \`${head2(fix)}\` works.`, recs[i]!, `\`${cmd}\`: ${err}`);
      }
    }
    if (r.t === 'libindex_hint' && r.found === false && Array.isArray(r.suggestions) && r.suggestions.length) {
      const where = [str(r.container), str(r.name)].filter(Boolean).join('.');
      const has = (r.suggestions as unknown[]).slice(0, 5).map(String).join(', ');
      add('library', `${str(r.lang)}:${where}`, `\`${where}\` does not exist in the installed ${str(r.lang)} libraries; nearby: ${has}.`, recs[i]!, `no ${where}; nearby ${has}`);
    }
    if (r.t === 'destructive' && r.approved === false && str(r.cmd)) {
      const c = oneLine(str(r.cmd), 80);
      add('refused', c, `Do not run \`${c}\`; the user refused it.`, recs[i]!, `refused \`${c}\``);
    }
    if (r.t === 'ask') {
      const ans = recs.slice(i + 1).find((x) => x.r.t === 'answer');
      if (ans && ans.r.auto === false && str(ans.r.text).trim()) {
        const q = oneLine(str(r.summary), 80);
        const a = oneLine(str(ans.r.choice) || str(ans.r.text), 80);
        add('answer', `${str(r.kind)}:${q}`, `Asked "${q}": the answer was "${a}".`, ans, `answer "${a}"`);
      }
    }
  }
  return out;
}

/**
 * Lessons from every run's ledger: check commands that passed, environment errors and the command that worked
 * instead, library names that do not exist, refused commands, and the user's answers. A lesson is kept when it is
 * seen in MIN_RUNS runs; the newest wording wins and every sighting is a source.
 */
export function mine(root: string): Lesson[] {
  const byKey = new Map<string, Lesson>();
  for (const recs of readLedgers(root)) {
    const seen = new Set<string>();
    for (const l of lessonsOf(recs, root)) {
      const cur = byKey.get(l.key);
      if (!cur) byKey.set(l.key, l);
      else {
        cur.text = l.text;
        if (!seen.has(l.key)) cur.sources.push(...l.sources);
      }
      seen.add(l.key);
    }
  }
  return [...byKey.values()].filter((l) => new Set(l.sources.map((s) => s.run)).size >= MIN_RUNS);
}
