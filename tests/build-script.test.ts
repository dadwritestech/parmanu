import { describe, expect, test } from 'bun:test';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { exeName, onPath, parseBuildArgs } from '../scripts/build';

describe('build script', () => {
  test('the executable is anu.exe on Windows, anu elsewhere', () => {
    expect(exeName('win32')).toBe('anu.exe');
    expect(exeName('linux')).toBe('anu');
  });

  test('onPath ignores case and trailing slashes on Windows only', () => {
    expect(onPath('C:/Users/me/.local/bin', 'C:\\Windows;c:\\users\\ME\\.local\\bin\\', 'win32')).toBe(true);
    expect(onPath('C:\\tools', 'C:\\Windows;C:\\other', 'win32')).toBe(false);
    expect(onPath('/home/me/.local/bin', '/usr/bin:/home/me/.local/bin/', 'linux')).toBe(true);
    expect(onPath('/home/me/.local/BIN', '/home/me/.local/bin', 'linux')).toBe(false);
  });

  test('--install defaults to ~/.local/bin; --dir picks another', () => {
    expect(parseBuildArgs([])).toEqual({ install: false, dir: join(homedir(), '.local', 'bin') });
    expect(parseBuildArgs(['--install', '--dir', 'out/bin'])).toEqual({ install: true, dir: resolve('out/bin') });
  });
});
