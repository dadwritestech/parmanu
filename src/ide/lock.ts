import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { settingsHome } from '../config/settings';

/** An editor that parmanu can link to: what its lock file says, plus the port from the file's name. */
export interface IdeLock {
  port: number;
  pid: number;
  workspaceFolders: string[];
  ideName: string;
  token: string;
}

/** Where editors write their lock files: `ide` under settingsHome(env). */
export function lockDir(env: Record<string, string | undefined>): string {
  return join(settingsHome(env), 'ide');
}

/** True when a process with this pid is running. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return err.code === 'EPERM';
  }
}

/** The locks in dir, sorted by port. */
export function readLocks(
  dir: string,
  alive: (pid: number) => boolean = pidAlive,
): IdeLock[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  const files = readdirSync(dir);
  const locks: IdeLock[] = [];
  for (const f of files) {
    const m = /^(\d+)\.lock$/.exec(f);
    if (!m) continue;
    const port = Number(m[1]);
    const raw = readFileSync(join(dir, f), 'utf8');
    let obj: unknown;
    try {
      obj = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    const o = obj as Record<string, unknown>;
    const pid = o.pid;
    const workspaceFolders = o.workspaceFolders;
    const ideName = o.ideName;
    const token = o.token;
    if (typeof pid !== 'number') continue;
    if (!Array.isArray(workspaceFolders) || !workspaceFolders.every((v) => typeof v === 'string')) continue;
    if (typeof ideName !== 'string') continue;
    if (typeof token !== 'string') continue;
    if (!alive(pid)) continue;
    locks.push({ port, pid, workspaceFolders, ideName, token });
  }
  locks.sort((a, b) => a.port - b.port);
  return locks;
}

/** True when path is folder or inside it. */
export function within(
  folder: string,
  path: string,
  platform: string = process.platform,
): boolean {
  const folderClean = folder.replace(/\/+$/, '');
  const pathClean = path.replace(/\/+$/, '');
  if (platform === 'win32') {
    const f = folderClean.replace(/[\\/]/g, '/').toLowerCase();
    const p = pathClean.replace(/[\\/]/g, '/').toLowerCase();
    return p === f || p.startsWith(f + '/');
  }
  return pathClean === folderClean || pathClean.startsWith(folderClean + '/');
}

/** The lock to link to for cwd, or null when no editor has it open. */
export function findLock(
  locks: IdeLock[],
  cwd: string,
  port?: number,
  platform: string = process.platform,
): IdeLock | null {
  const candidates: { lock: IdeLock; depth: number }[] = [];
  for (const lk of locks) {
    let best = -1;
    for (const wf of lk.workspaceFolders) {
      if (within(wf, cwd, platform)) {
        const d = cwd.length - wf.length;
        if (d > best) best = d;
      }
    }
    if (best < 0) continue;
    candidates.push({ lock: lk, depth: best });
  }
  if (candidates.length === 0) return null;
  if (port !== undefined) {
    const found = candidates.find((c) => c.lock.port === port);
    if (found) return found.lock;
  }
  candidates.sort((a, b) => a.depth - b.depth);
  return candidates[0]!.lock;
}
