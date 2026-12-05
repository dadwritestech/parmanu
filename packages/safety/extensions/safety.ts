// @parmanu/safety: stops the tool calls that do lasting damage, each with a one-line reason the model sees.
//   - rm -r/-f on a path outside the project (or ~, $HOME, a drive root)
//   - reading or writing secret files: .env*, *.pem, *.key, SSH keys, JSON files that hold API keys or tokens
//   - git push --force (or -f, --force-with-lease) to the default branch
// /safety lists what it stopped this session.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';

interface Api {
  readonly cwd: string;
  on(event: 'tool_call', handler: (e: { name: string; args: Record<string, unknown> }) => { block: string } | undefined): void;
  registerCommand(name: string, cmd: { description: string; run(arg: string): void }): void;
  notify(text: string): void;
}

/** What git says about the project; a function so tests can stand in for git. */
export interface GitInfo {
  /** The branch HEAD is on, or '' when detached or not a repository. */
  current(): string;
  /** The default branches: origin's HEAD when known, plus main and master. */
  defaults(): string[];
}

const git = (cwd: string, args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? r.stdout.trim() : '';
};

export const realGit = (cwd: string): GitInfo => ({
  current: () => git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).replace(/^HEAD$/, ''),
  defaults: () => {
    const origin = git(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, '');
    return [...new Set([origin, 'main', 'master'].filter(Boolean))];
  },
});

// ---- secret files

/** Example and template env files are meant to be read and committed. */
const ENV_EXAMPLE = /^\.env\.(example|sample|template|dist)$/i;
const SSH_KEY = /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/;

/** A file name that holds secrets by its name alone. */
export function secretName(file: string): boolean {
  const b = basename(file.replace(/\\/g, '/'));
  if (/^\.env(\..+)?$/i.test(b)) return !ENV_EXAMPLE.test(b);
  if (/\.(pem|key|p12|pfx)$/i.test(b)) return true;
  return SSH_KEY.test(b);
}

/** A JSON field whose name says key, token, secret or password, holding a value long enough to be one. */
const KEY_FIELD = /"[\w-]*(api[_-]?key|apikey|token|secret|password)[\w-]*"\s*:\s*"[^"]{8,}"/i;

/** A .json file whose content holds a key field (read at most 1 MB). */
export function secretJson(path: string): boolean {
  if (!/\.json$/i.test(path)) return false;
  try {
    if (!existsSync(path) || statSync(path).size > 1_000_000) return false;
    return KEY_FIELD.test(readFileSync(path, 'utf8'));
  } catch {
    return false;
  }
}

// ---- shell words

/** Splits a command line into words, keeping quoted text together (good enough to find paths and flags). */
export function words(cmd: string): string[] {
  return [...cmd.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
}

/** The commands of a line: split on ; && || | and newlines. */
const segments = (cmd: string): string[][] => cmd.split(/&&|\|\||[;|\n]/).map((s) => words(s.trim())).filter((w) => w.length);

/** Whether a path the shell will see lands outside the project. */
function outside(p: string, cwd: string): boolean {
  if (/^(~|\$HOME|\$\{HOME\}|%USERPROFILE%)/.test(p)) return true;
  if (/^[a-zA-Z]:[\\/]?$/.test(p) || p === '/' || p === '/*') return true;
  const abs = isAbsolute(p) || /^[a-zA-Z]:[\\/]/.test(p) ? resolve(p) : resolve(cwd, p);
  const rel = relative(resolve(cwd), abs);
  return rel === '' ? false : rel.startsWith('..') || isAbsolute(rel);
}

function rmOutside(seg: string[], cwd: string): string | undefined {
  const at = seg.findIndex((w) => w === 'rm' || w.endsWith('/rm'));
  if (at < 0) return undefined;
  const rest = seg.slice(at + 1);
  const flags = rest.filter((w) => /^-[a-zA-Z]+$/.test(w)).join('');
  const recursive = /r/i.test(flags) || rest.includes('--recursive');
  if (!recursive) return undefined;
  const target = rest.filter((w) => !w.startsWith('-')).find((p) => outside(p, cwd));
  return target === undefined ? undefined : `rm -r on ${target}, outside the project, is blocked by @parmanu/safety`;
}

function forcePush(seg: string[], g: GitInfo): string | undefined {
  const at = seg.indexOf('git');
  if (at < 0 || seg[at + 1] !== 'push') return undefined;
  const rest = seg.slice(at + 2);
  const force = rest.some((w) => w === '-f' || w === '--force' || w.startsWith('--force-with-lease') || (/^-[a-zA-Z]+$/.test(w) && w.includes('f')));
  const plusRef = rest.find((w) => /^\+/.test(w));
  if (!force && !plusRef) return undefined;
  const defaults = g.defaults();
  // The refspecs: words after the remote that are not flags. "src:dst" pushes to dst; "+ref" forces ref.
  // A bare push, or HEAD, means the branch HEAD is on.
  const refs = rest.filter((w) => !w.startsWith('-')).slice(1).map((r) => r.replace(/^\+/, '').split(':').pop()!.replace(/^refs\/heads\//, ''));
  const hit = (refs.length ? refs : ['HEAD']).map((r) => (r === 'HEAD' ? g.current() : r)).find((r) => r && defaults.includes(r));
  return hit ? `a force push to ${hit}, the default branch, is blocked by @parmanu/safety` : undefined;
}

/** The reason a tool call is refused, or undefined when it may run. */
export function check(name: string, args: Record<string, unknown>, cwd: string, g: GitInfo = realGit(cwd)): string | undefined {
  if (name === 'read' || name === 'write' || name === 'edit' || name === 'grep') {
    const p = typeof args.path === 'string' ? args.path : '';
    if (!p) return undefined;
    if (secretName(p)) return `${p} holds secrets; @parmanu/safety keeps it out of the chat`;
    if (name !== 'write' && secretJson(resolve(cwd, p))) return `${p} holds API keys or tokens; @parmanu/safety keeps it out of the chat`;
    return undefined;
  }
  if (name !== 'bash') return undefined;
  const cmd = String(args.cmd ?? args.command ?? '');
  for (const seg of segments(cmd)) {
    const why = rmOutside(seg, cwd) ?? forcePush(seg, g);
    if (why) return why;
    const secret = seg.slice(1).find((w) => secretName(w) || secretJson(resolve(cwd, w)));
    if (secret) return `${secret} holds secrets; @parmanu/safety keeps it out of the chat`;
  }
  return undefined;
}

export default function (parmanu: Api) {
  const stopped: string[] = [];
  const g = realGit(parmanu.cwd);
  parmanu.on('tool_call', (e) => {
    const why = check(e.name, e.args, parmanu.cwd, g);
    if (!why) return undefined;
    stopped.push(why);
    return { block: why };
  });
  parmanu.registerCommand('safety', {
    description: 'what @parmanu/safety stopped this session',
    run: () => parmanu.notify(stopped.length ? stopped.join('\n') : 'Nothing stopped yet.'),
  });
}
