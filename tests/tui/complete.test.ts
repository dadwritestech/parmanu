import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commonPrefix, fileItems, fuzzyScore, listFiles, pathItems, slashItems } from '../../src/tui/complete';
import { makeRepo } from '../helpers/repo';

const CMDS = [
  { name: 'help', help: 'show help' },
  { name: 'model', help: 'pick a model' },
  { name: 'new', help: 'new session' },
  { name: 'quit', help: 'leave' },
];

describe('fuzzyScore', () => {
  test('prefix beats scattered; no match is -1', () => {
    expect(fuzzyScore('src', 'src/main.ts')).toBeGreaterThan(fuzzyScore('src', 'tests/rsc.ts'));
    expect(fuzzyScore('mts', 'src/main.ts')).toBeGreaterThan(0);
    expect(fuzzyScore('xyz', 'src/main.ts')).toBe(-1);
  });
});

describe('slashItems', () => {
  test('a bare slash lists every command; a prefix narrows it', () => {
    expect(slashItems('/', CMDS).map((i) => i.label)).toEqual(['/help', '/model', '/new', '/quit']);
    expect(slashItems('/m', CMDS).map((i) => i.label)).toEqual(['/model']);
    expect(slashItems('/n', CMDS)[0]!.value).toBe('/new ');
    expect(slashItems('hello', CMDS)).toEqual([]);
  });
});

describe('files', () => {
  test('listFiles lists tracked and untracked files; @ completion ranks them', () => {
    const root = makeRepo({ 'src/main.ts': 'x', 'README.md': 'y' });
    writeFileSync(join(root, 'notes.txt'), 'z');
    const files = listFiles(root);
    expect(files).toContain('src/main.ts');
    expect(files).toContain('notes.txt');
    const items = fileItems('@main', files);
    expect(items[0]!.label).toBe('src/main.ts');
    expect(items[0]!.value).toBe('@src/main.ts ');
    expect(fileItems('main', files)).toEqual([]);
  });

  test('pathItems completes names in a directory, directories with a slash', () => {
    const root = makeRepo({ 'src/main.ts': 'x', 'src/menu.ts': 'y' });
    mkdirSync(join(root, 'src', 'mods'));
    expect(pathItems('sr', root).map((i) => i.label)).toEqual(['src/']);
    expect(pathItems('src/m', root).map((i) => i.label)).toEqual(['src/main.ts', 'src/menu.ts', 'src/mods/']);
    expect(pathItems('src/main', root)[0]!.value).toBe('src/main.ts ');
    expect(pathItems('nope/x', root)).toEqual([]);
  });

  test('commonPrefix', () => {
    expect(commonPrefix(['src/main.ts', 'src/menu.ts'])).toBe('src/m');
    expect(commonPrefix([])).toBe('');
  });
});
