import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findLock, type IdeLock, lockDir, pidAlive, readLocks, within } from '../../src/ide/lock';

const dir = () => mkdtempSync(join(tmpdir(), 'parmanu-ide-'));
const lock = (port: number, folders: string[], ideName = 'Visual Studio Code'): IdeLock => ({
  port,
  pid: 100 + port,
  workspaceFolders: folders,
  ideName,
  token: `t${port}`,
});

describe('editor lock files', () => {
  test('the lock folder is ide under the parmanu home', () => {
    expect(lockDir({ ANU_HOME: join('h', 'x') })).toBe(join('h', 'x', 'ide'));
  });

  test('readLocks reads <port>.lock files, takes the port from the name, and skips bad or dead ones', () => {
    const d = dir();
    writeFileSync(join(d, '5001.lock'), JSON.stringify({ pid: 10, workspaceFolders: ['/a'], ideName: 'VS Code', token: 'x' }));
    writeFileSync(join(d, '5002.lock'), 'not json');
    writeFileSync(join(d, '5003.lock'), JSON.stringify({ pid: 'no', workspaceFolders: ['/a'], ideName: 'X', token: 'x' }));
    writeFileSync(join(d, '5004.lock'), JSON.stringify({ pid: 11, workspaceFolders: '/a', ideName: 'X', token: 'x' }));
    writeFileSync(join(d, 'notes.txt'), 'x');
    writeFileSync(join(d, 'abc.lock'), JSON.stringify({ pid: 1, workspaceFolders: [], ideName: 'X', token: 'x' }));
    expect(readLocks(d, () => true)).toEqual([{ port: 5001, pid: 10, workspaceFolders: ['/a'], ideName: 'VS Code', token: 'x' }]);
    expect(readLocks(d, (pid) => pid !== 10)).toEqual([]);
    expect(readLocks(join(d, 'missing'), () => true)).toEqual([]);
  });

  test('pidAlive: this process is alive, a pid that cannot exist is not', () => {
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(2_147_000_000)).toBe(false);
  });

  test('within: the folder itself and paths under it; Windows ignores case and slash direction', () => {
    expect(within('/proj', '/proj', 'linux')).toBe(true);
    expect(within('/proj', '/proj/a/b', 'linux')).toBe(true);
    expect(within('/proj/', '/proj/a', 'linux')).toBe(true);
    expect(within('/proj', '/project', 'linux')).toBe(false);
    expect(within('/Proj', '/proj', 'linux')).toBe(false);
    expect(within('C:\\Proj', 'c:\\proj\\src', 'win32')).toBe(true);
    expect(within('c:/proj', 'C:\\Proj', 'win32')).toBe(true);
    expect(within('C:\\proj', 'C:\\projects', 'win32')).toBe(false);
  });

  test('findLock: only editors whose workspace holds the folder; ANU_IDE_PORT wins, then the deepest folder', () => {
    const locks = [lock(1, ['/w']), lock(2, ['/other', '/w/app']), lock(3, ['/elsewhere'])];
    expect(findLock(locks, '/nowhere', undefined, 'linux')).toBeNull();
    expect(findLock(locks, '/w/app/src', undefined, 'linux')?.port).toBe(2);
    expect(findLock(locks, '/w/lib', undefined, 'linux')?.port).toBe(1);
    expect(findLock(locks, '/w/app/src', 1, 'linux')?.port).toBe(1);
    // A port that does not hold the folder is ignored.
    expect(findLock(locks, '/w/app/src', 3, 'linux')?.port).toBe(2);
    expect(findLock([], '/w', undefined, 'linux')).toBeNull();
  });
});
