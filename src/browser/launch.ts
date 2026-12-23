import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn, ChildProcess } from 'node:child_process';
import { killTree } from '../tools/procs';

/** A browser problem the model should read (no browser, it did not start, a page did not load, a stale ref). */
export class BrowserError extends Error {}

/** The command names looked up on PATH, in this order. */
export const PATH_NAMES: string[] = [
  'chrome',
  'google-chrome',
  'google-chrome-stable',
  'msedge',
  'microsoft-edge',
  'chromium',
  'chromium-browser',
];

/** The standard install paths for a platform, Chrome first, then Edge, then Chromium. */
export function installPaths(env: Record<string, string | undefined>, platform: string): string[] {
  if (platform === 'win32') {
    const pf = env.PROGRAMFILES;
    const pf86 = env['PROGRAMFILES(X86)'];
    const la = env.LOCALAPPDATA;
    const r: string[] = [];
    if (pf) r.push(`${pf}\\Google\\Chrome\\Application\\chrome.exe`);
    if (pf86) r.push(`${pf86}\\Google\\Chrome\\Application\\chrome.exe`);
    if (la) r.push(`${la}\\Google\\Chrome\\Application\\chrome.exe`);
    if (pf86) r.push(`${pf86}\\Microsoft\\Edge\\Application\\msedge.exe`);
    if (pf) r.push(`${pf}\\Microsoft\\Edge\\Application\\msedge.exe`);
    if (la) r.push(`${la}\\Chromium\\Application\\chrome.exe`);
    return r;
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/microsoft-edge',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ];
}

/** ANU_BROWSER, else the first PATH_NAMES on PATH, else the first install path that exists; null when none. */
export function findBrowser(
  env: Record<string, string | undefined>,
  exists?: (p: string) => boolean,
  which?: (cmd: string) => string | null,
  platform?: string,
): string | null {
  const _exists = exists ?? existsSync;
  const _which = which ?? ((c: string) => Bun.which(c));
  const _platform = platform ?? process.platform;

  if (env.ANU_BROWSER) {
    if (_exists(env.ANU_BROWSER)) return env.ANU_BROWSER;
    throw new BrowserError(`ANU_BROWSER is ${env.ANU_BROWSER}, which does not exist`);
  }

  for (const name of PATH_NAMES) {
    const p = _which(name);
    if (p) return p;
  }

  for (const p of installPaths(env, _platform)) {
    if (_exists(p)) return p;
  }

  return null;
}

/** The command-line arguments for a launch. */
export function launchArgs(profileDir: string, visible: boolean, extra: string[] = []): string[] {
  const args: string[] = [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
  ];
  if (!visible) args.push('--headless=new');
  args.push(...extra);
  args.push('about:blank');
  return args;
}

/** Waits for <profileDir>/DevToolsActivePort to hold a port and a path; returns ws://127.0.0.1:<port><path>. */
export function readDevToolsUrl(profileDir: string, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const poll = (): void => {
      if (Date.now() - start >= timeoutMs) {
        reject(new BrowserError(`the browser did not open its debugging port within ${timeoutMs / 1000}s`));
        return;
      }
      const file = `${profileDir}/DevToolsActivePort`;
      try {
        const text = readFileSync(file, 'utf8');
        const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
        if (lines.length >= 2 && lines[1]!.startsWith('/')) {
          resolve(`ws://127.0.0.1:${lines[0]!}${lines[1]!}`);
          return;
        }
      } catch {
        // file not ready
      }
      setTimeout(poll, 50);
    };
    poll();
  });
}

export interface Launched {
  wsUrl: string;
  pid: number;
  /** Kills the browser process tree (by PID). */
  kill(): void;
}

/** Starts the browser and waits until its debugging port is open. */
export function launchBrowser(o: {
  bin: string;
  profileDir: string;
  visible?: boolean;
  timeoutMs?: number;
  /** More command-line switches. */
  args?: string[];
}): Promise<Launched> {
  return new Promise((resolve, reject) => {
    const { bin, profileDir, visible = false, timeoutMs = 15_000 } = o;

    mkdirSync(profileDir, { recursive: true });
    try {
      unlinkSync(`${profileDir}/DevToolsActivePort`);
    } catch {
      // may not exist
    }

    const proc = spawn(bin, launchArgs(profileDir, visible, o.args), { stdio: 'ignore' });

    const onExit = (): void => {
      clearTimeout(timer);
      if (proc.exitCode !== null && proc.exitCode !== undefined) {
        reject(new BrowserError(`the browser exited with code ${proc.exitCode} before it opened its debugging port`));
      }
    };
    proc.on('exit', onExit);

    proc.on('error', (e: Error) => {
      clearTimeout(timer);
      proc.off('exit', onExit);
      reject(new BrowserError(`the browser could not start: ${e.message}`));
    });

    const timer = setTimeout(
      () => {
        proc.off('exit', onExit);
        reject(new BrowserError(`the browser did not open its debugging port within ${timeoutMs / 1000}s`));
      },
      timeoutMs + 1000,
    );

    readDevToolsUrl(profileDir, timeoutMs)
      .then((wsUrl) => {
        clearTimeout(timer);
        proc.off('exit', onExit);
        resolve({
          wsUrl,
          pid: proc.pid!,
          kill: () => killTree(proc.pid!),
        });
      })
      .catch((e) => {
        clearTimeout(timer);
        proc.off('exit', onExit);
        reject(e);
      });
  });
}
