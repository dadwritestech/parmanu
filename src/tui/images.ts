import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { ImagePart } from '../llm/types';

/** An image waiting to go with the next message: where it came from, and its bytes. */
export interface Attachment extends ImagePart {
  name: string;
  bytes: number;
}

/** Larger files are refused: providers reject them and they fill the context. */
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** The MIME type from the file's first bytes (PNG, JPEG, GIF, WebP); null for anything else. */
export function imageMime(b: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

/** Bytes → an attachment; throws with a reason the user can act on. */
export function toAttachment(name: string, b: Uint8Array): Attachment {
  const mime = imageMime(b);
  if (!mime) throw new Error(`${name} is not a PNG, JPEG, GIF or WebP image`);
  if (b.length > IMAGE_MAX_BYTES) throw new Error(`${name} is ${Math.round(b.length / 1024 / 1024)} MB; images over 10 MB are not sent`);
  return { name, mime, data: Buffer.from(b).toString('base64'), bytes: b.length };
}

/** @path ending in an image extension; punctuation after it (a comma, a full stop) ends the path. */
const IMAGE_REF = /(?:^|\s)@(\S+?\.(?:png|jpe?g|gif|webp))(?=[\s,;:!?.)\]]|$)/gi;

/**
 * The images a message names as @path (relative to root, or absolute). The text is sent as typed, so the model
 * sees which file each picture is; @paths that are not image files are left to the model as before.
 */
export function atImages(text: string, root: string): { images: Attachment[]; errors: string[] } {
  const images: Attachment[] = [];
  const errors: string[] = [];
  for (const m of text.matchAll(IMAGE_REF)) {
    const ref = m[1]!;
    const path = isAbsolute(ref) ? ref : join(root, ref);
    if (!existsSync(path) || !statSync(path).isFile()) {
      errors.push(`@${ref}: no such file`);
      continue;
    }
    try {
      images.push(toAttachment(ref, readFileSync(path)));
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return { images, errors };
}

/** Runs one clipboard reader; its stdout as bytes, or null when it is missing or found no image. */
function run(cmd: string, args: string[]): Buffer | null {
  const r = spawnSync(cmd, args, { maxBuffer: IMAGE_MAX_BYTES * 2, windowsHide: true });
  return !r.error && r.status === 0 && r.stdout?.length ? r.stdout : null;
}

const WINDOWS_CLIPBOARD = [
  'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
  '$i = [System.Windows.Forms.Clipboard]::GetImage()',
  'if ($i) { $m = New-Object System.IO.MemoryStream; $i.Save($m, [System.Drawing.Imaging.ImageFormat]::Png); [Convert]::ToBase64String($m.ToArray()) }',
].join('; ');

/** The clipboard's image as PNG (or what the OS tool gives), or null when it holds none. */
export function readClipboardImage(platform: string = process.platform): Uint8Array | null {
  if (platform === 'win32') {
    const out = run('powershell', ['-NoProfile', '-STA', '-Command', WINDOWS_CLIPBOARD]);
    return out ? Buffer.from(out.toString('utf8').trim(), 'base64') : null;
  }
  if (platform === 'darwin') {
    const dir = mkdtempSync(join(tmpdir(), 'parmanu-clip-'));
    const file = join(dir, 'clip.png');
    try {
      const script = `set f to open for access POSIX file "${file}" with write permission\nwrite (the clipboard as «class PNGf») to f\nclose access f`;
      const r = spawnSync('osascript', ['-e', script], { windowsHide: true });
      return !r.error && r.status === 0 && existsSync(file) ? readFileSync(file) : null;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return run('wl-paste', ['--no-newline', '--type', 'image/png']) ?? run('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o']);
}
