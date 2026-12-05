import { isAbsolute, relative, resolve } from 'node:path';
import type { Ledger } from '../ledger/ledger';
import type { LibIndex } from '../libindex/index';
import type { ToolSchema } from '../llm/types';
import type { AskAnswer, AskTrigger } from '../signals/types';

export interface EditRecord {
  path: string;
  ok: boolean;
  reason?: string;
}

export interface ToolContext {
  root: string;
  ledger: Ledger;
  edits: EditRecord[];
  shellTimeoutMs: number;
  ask(t: AskTrigger): Promise<AskAnswer>;
  approveDestructive(cmd: string): Promise<boolean>;
  loadSkill?(name: string): string | null;
  /** The installed-library index, when the run has one (lookup tool, hints under failing output). */
  lib?: LibIndex;
}

export interface Tool {
  schema: ToolSchema;
  readOnly: boolean;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

/** A tool error goes back to the model as the tool result. It never stops the run. */
export class ToolError extends Error {}

export const norm = (p: string) => p.replaceAll('\\', '/');

/** The working directory ANU_EXEC runs commands in (its `-w`/`--workdir`), which is the repository root there. */
export function execWorkdir(env: Record<string, string | undefined> = process.env): string | null {
  const m = env.ANU_EXEC?.match(/(?:^|\s)(?:-w|--workdir)(?:\s+|=)(\/\S*)/);
  return m ? m[1].replace(/\/+$/, '') : null;
}

export function resolveInRoot(root: string, p: unknown): string {
  if (typeof p !== 'string' || !p.trim()) throw new ToolError('path is required');
  // The shell runs in a container whose workdir is the repo, so the model sees paths like /testbed/x; map them back.
  const wd = execWorkdir();
  let path = norm(p);
  if (wd && (path === wd || path.startsWith(`${wd}/`))) path = path.slice(wd.length).replace(/^\/+/, '') || '.';
  const abs = resolve(root, path);
  const rel = relative(root, abs);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new ToolError(`path is outside the repository: ${p}. Use paths relative to the repository root (the shell's working directory).`);
  }
  return abs;
}
