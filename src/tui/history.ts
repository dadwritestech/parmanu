import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Env, settingsHome } from '../config/settings';

/** Prompt history: one JSON line per sent message, `{root, text}`, in ~/.anu/history.jsonl. */
export const historyPath = (env: Env): string => join(settingsHome(env), 'history.jsonl');

/** The messages sent in this project, oldest first, without repeats in a row; at most max. */
export function loadHistory(path: string, root: string, max = 500): string[] {
  if (!existsSync(path)) return [];
  const out: string[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as { root?: string; text?: string };
      if (e.root === root && typeof e.text === 'string' && e.text !== out.at(-1)) out.push(e.text);
    } catch {
      // a torn line: skip it
    }
  }
  return out.slice(-max);
}

export function addHistory(path: string, root: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify({ root, text })}\n`);
}
