import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Env } from '../config/settings';

/** The editor Ctrl+G opens: $VISUAL, then $EDITOR, else notepad on Windows and vi elsewhere. */
export function editorCommand(env: Env, platform: string = process.platform): string {
  return env.VISUAL?.trim() || env.EDITOR?.trim() || (platform === 'win32' ? 'notepad' : 'vi');
}

/**
 * Writes text to a temp file, runs the editor on it (it has the terminal until it exits) and returns the saved
 * text without its trailing newlines; null when the editor could not run or exited with an error.
 */
/** Opens a file in $VISUAL or $EDITOR and waits; false when the editor did not exit cleanly. */
export function openInEditor(file: string, env: Env): boolean {
  const r = spawnSync(`${editorCommand(env)} "${file}"`, { shell: true, stdio: 'inherit', env: env as NodeJS.ProcessEnv });
  return !r.error && r.status === 0;
}

export function editInEditor(text: string, env: Env): string | null {
  const dir = mkdtempSync(join(tmpdir(), 'parmanu-edit-'));
  const file = join(dir, 'message.md');
  try {
    writeFileSync(file, text);
    const r = spawnSync(`${editorCommand(env)} "${file}"`, { shell: true, stdio: 'inherit', env: env as NodeJS.ProcessEnv });
    if (r.error || r.status !== 0) return null;
    return readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
