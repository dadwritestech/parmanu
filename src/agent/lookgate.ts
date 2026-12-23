import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Env } from '../runtime/deps';
import type { LookResult } from '../browser/look';

/**
 * The page walk as a gate on finishing (browser/look.ts does the walking). A run that built a web page may not end
 * before the page has been opened and used once, and the model has read what happened. The model's own tests cannot
 * stand in for this: they are written by the same model that wrote the bug.
 */
export type Look = (file: string, budgetMs: number) => Promise<LookResult | null>;

/** Looks per run: the first is always reported, later ones only when something is still wrong. */
export const MAX_LOOKS = 3;
/** Failed checks before a run that has not finished is shown its page, and how often that happens. */
export const STUCK_FAILS = 4;
export const MAX_STUCK_LOOKS = 2;
/** With less time than this left there is no time to act on what the walk finds. */
export const LOOK_MIN_LEFT_MS = 90_000;
const REPORT_CHARS = 4_500;
const LINE_CHARS = 700;

/** ANU_LOOK=0 turns the page walk off. */
export function lookFromEnv(env: Env): Look | undefined {
  if (env.ANU_LOOK === '0') return undefined;
  return async (file, budgetMs) => {
    // Loaded here so that a run without a page never pays for the browser code.
    const { findBrowser } = await import('../browser/launch');
    const bin = findBrowser(env);
    if (!bin) return null;
    const { lookAt } = await import('../browser/look');
    return lookAt({ bin, url: pathToFileURL(file).href, budgetMs });
  };
}

const read = (root: string, f: string): string => {
  const p = join(root, f);
  return existsSync(p) && statSync(p).isFile() ? readFileSync(p, 'utf8') : '';
};

/** A page that opens from disk as it is. Templates, and pages that need a dev server or a bundler, do not. */
function opensFromDisk(html: string): boolean {
  if (!/<(html|body|script|div|canvas|button|main)\b/i.test(html)) return false;
  if (/\{%|<%|\{\{/.test(html.replace(/<script[\s\S]*?<\/script>/gi, ''))) return false;
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    const src = /\bsrc\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1];
    if (!src || /^(https?:)?\/\//.test(src)) continue;
    if (src.startsWith('/') || /type\s*=\s*["']?module/i.test(tag)) return false;
  }
  return true;
}

const NOT_AN_APP = /(^|\/)(tests?|__tests__|spec|node_modules|coverage|dist|build|docs?|fixtures?|reports?)\/|(^|\/)[^/]*\b(test|spec)\b[^/]*\.html?$/i;

/** The page this run built or changed, relative to root: an index.html over others, a shallow one over a deep one. */
export function pageToLookAt(root: string, changed: string[]): string | null {
  const html = new Set(changed.filter((f) => /\.html?$/i.test(f)));
  // A changed script or style belongs to the index page beside or above it that names it.
  for (const f of changed.filter((x) => /\.(m?js|css)$/i.test(x))) {
    for (let d = posix.dirname(f); ; d = posix.dirname(d)) {
      const page = d === '.' ? 'index.html' : `${d}/index.html`;
      if (read(root, page).includes(basename(f))) html.add(page);
      if (d === '.' || d === '/' || dirname(d) === d) break;
    }
  }
  const rank = (f: string) => f.split('/').length * 2 + (/^index\.html?$/i.test(basename(f)) ? 0 : 1);
  return (
    [...html]
      .filter((f) => !NOT_AN_APP.test(f) && opensFromDisk(read(root, f)))
      .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))[0] ?? null
  );
}

/** What the page is made of now, so that a change to the tests alone does not call for another walk. */
export function pageState(root: string, changed: string[]): string {
  const parts = changed.filter((f) => /\.(html?|m?js|css|json|svg)$/i.test(f) && !NOT_AN_APP.test(f) && !/\b(test|spec)\b/i.test(basename(f)));
  return String(Bun.hash(parts.sort().map((f) => `${f}\0${read(root, f)}`).join('\0')));
}

/** The report at a size a small model reads to the end: long lines cut, then whole lines left out. */
export function clipReport(report: string): string {
  const out: string[] = [];
  let n = 0;
  const lines = report.split('\n');
  for (const l of lines) {
    const s = l.length > LINE_CHARS ? `${l.slice(0, LINE_CHARS)}…` : l;
    if (n + s.length > REPORT_CHARS) {
      out.push(`(${lines.length - out.length} more lines left out)`);
      break;
    }
    out.push(s);
    n += s.length + 1;
  }
  return out.join('\n');
}

/** What a look found wrong, one sentence each. */
export function wrongAt(r: Pick<LookResult, 'hard' | 'dead'>): string[] {
  return [...r.hard, ...r.dead.map((d) => (d.includes(':') ? d : `${d}: clicked, and nothing visible changed`))];
}

export function lookMessage(page: string, r: LookResult, round: number | 'stuck'): string {
  if (round === 'stuck')
    return `PAGE CHECK: the check keeps failing, so parmanu opened ${page} in a real browser and used each control once, on a fresh page each time. This is what really happened:
${clipReport(r.report)}

Fix uncaught errors first, at the line they name. Then look for the line above that explains why the check fails.`;
  if (round === 1)
    return `PAGE CHECK before finishing. parmanu opened ${page} in a real browser and used each control once, on a fresh page each time. This is what a person would have seen:
${clipReport(r.report)}

Compare every line with the task. An uncaught error, a control that changes nothing, a Pause that does not stop, bars that do not move or a value that is lost is a bug even when your tests pass. Some lines are fine as they are (Undo with nothing to undo). Fix the code for each line that does not match the task.`;
  return `PAGE CHECK again: parmanu opened ${page} after your changes. Still wrong:
${clipReport(wrongAt(r).map((x) => `- ${x}`).join('\n'))}
Fix the code, then finish. If one of these is right for this task, say why in one sentence and call finish.`;
}

/** Does this look go back to the model? The first always, the second for anything suspicious, the last for errors only. */
export function worthSending(r: LookResult, round: number): boolean {
  if (round === 1) return Boolean(r.report);
  return r.hard.length > 0 || (round === 2 && r.dead.length > 0);
}
