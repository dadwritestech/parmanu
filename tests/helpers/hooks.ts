import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A hook command that runs this JavaScript with bun; the event JSON from stdin is in `input`. */
export function hookScript(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'parmanu-hook-'));
  const file = join(dir, 'hook.mjs');
  writeFileSync(file, `const input = JSON.parse(await Bun.stdin.text());\n${body}\n`);
  return `"${process.execPath}" "${file}"`;
}
