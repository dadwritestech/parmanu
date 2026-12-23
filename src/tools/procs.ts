import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Every shell parmanu has running, so an interrupt can kill it with its children. Only parmanu's own PIDs. */
const live = new Set<number>();

export function trackPid(pid: number): void {
  live.add(pid);
}

export function untrackPid(pid: number): void {
  live.delete(pid);
}

export function livePids(): number[] {
  return [...live];
}

/** The processes under pid, deepest first (POSIX). */
function descendants(pid: number): number[] {
  const r = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' });
  const kids = (r.stdout ?? '').split(/\s+/).filter(Boolean).map(Number);
  return kids.flatMap((k) => [...descendants(k), k]);
}

/** One row of msys `ps`: its own PID, PPID and PGID, and the Windows PID. */
export interface MsysProc {
  pid: number;
  ppid: number;
  pgid: number;
  winpid: number;
}

/** Parses msys `ps` output (`PID PPID PGID WINPID TTY ...`, rows may start with a status letter). */
export function parseMsysPs(text: string): MsysProc[] {
  const rows: MsysProc[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*[A-Z]?\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(line);
    if (m) rows.push({ pid: +m[1]!, ppid: +m[2]!, pgid: +m[3]!, winpid: +m[4]! });
  }
  return rows;
}

/**
 * The Windows PIDs under a Git-bash shell. msys runs each exec through a stub process that exits, so Windows
 * parent links are broken and taskkill /T misses the children; msys keeps the real tree, which `ps` shows.
 * Children are found by msys parent, and by process group in case their parent already exited.
 */
export function msysDescendants(winpid: number, rows: MsysProc[]): number[] {
  const root = rows.find((r) => r.winpid === winpid);
  if (!root) return [];
  const found = new Set<number>();
  const walk = (pid: number): void => {
    for (const r of rows) {
      if ((r.ppid === pid || r.pgid === root.pid) && r.pid !== root.pid && !found.has(r.pid)) {
        found.add(r.pid);
        walk(r.pid);
      }
    }
  };
  walk(root.pid);
  return rows.filter((r) => found.has(r.pid) && r.winpid !== winpid).map((r) => r.winpid);
}

/**
 * Kills one process and everything under it, by PID. Never by image name. group is the msys process group of the
 * shell, when known: Git's bin/bash.exe is a launcher that msys `ps` does not list, so no walk can start from its PID.
 */
export function killTree(pid: number, group?: number): void {
  if (process.platform === 'win32') {
    const ps = spawnSync('bash', ['-c', 'ps'], { encoding: 'utf8' });
    const rows = parseMsysPs(ps.stdout ?? '');
    const root = rows.find((r) => r.pid === group)?.winpid;
    const pids = new Set([pid, ...msysDescendants(pid, rows)]);
    if (root) for (const p of [root, ...msysDescendants(root, rows)]) pids.add(p);
    for (const r of rows) if (r.pgid === group) pids.add(r.winpid);
    spawnSync('taskkill', ['/T', '/F', ...[...pids].flatMap((p) => ['/PID', String(p)])], { stdio: 'ignore' });
    return;
  }
  for (const p of [...descendants(pid), pid]) {
    try {
      process.kill(p, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

/** Kills every tracked shell tree; returns how many shells there were. */
export function killAll(): number {
  const pids = livePids();
  for (const pid of pids) killTree(pid);
  live.clear();
  return pids.length;
}

/**
 * Where each Git-bash shell parmanu starts writes its own msys PID ($$). A child the model backgrounds with `&`
 * (`python -m http.server 8080 &`) is re-parented to PID 1 when the shell exits, so no tree walk finds it, but it
 * keeps the shell's process group. Those groups are how the strays are found at exit. Windows only: on POSIX a
 * backgrounded child joins parmanu's own group.
 */
export const GROUP_FILE = join(tmpdir(), `anu-pg-${process.pid}`);

/** The msys process groups of the shells this process started. */
export function strayGroups(): number[] {
  if (!existsSync(GROUP_FILE)) return [];
  const ids = readFileSync(GROUP_FILE, 'utf8').split(/\s+/).filter(Boolean).map(Number).filter((n) => n > 0);
  return [...new Set(ids)];
}

/** The msys process group of one runShell call, from the line that call's shell wrote (`<pid> <call>`). */
export function groupOfCall(call: string): number | undefined {
  if (!existsSync(GROUP_FILE)) return undefined;
  const line = readFileSync(GROUP_FILE, 'utf8').split(/\r?\n/).find((l) => l.endsWith(` ${call}`));
  return line ? Number.parseInt(line, 10) || undefined : undefined;
}

/** Kills every process still alive in a group of a shell this process started; returns how many. By PID only. */
export function killStrays(): number {
  if (process.platform !== 'win32') return 0;
  const groups = strayGroups();
  rmSync(GROUP_FILE, { force: true });
  if (!groups.length) return 0;
  const ps = spawnSync('bash', ['-c', 'ps'], { encoding: 'utf8' });
  const pids = parseMsysPs(ps.stdout ?? '').filter((r) => groups.includes(r.pgid)).map((r) => r.winpid);
  if (pids.length) spawnSync('taskkill', ['/T', '/F', ...pids.flatMap((p) => ['/PID', String(p)])], { stdio: 'ignore' });
  return pids.length;
}
