import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_STYLES, discoverStyles, findStyle, styleSection } from '../../src/resources/styles';
import { makeRepo } from '../helpers/repo';

describe('output styles', () => {
  test('the built-in styles come first; default adds nothing', () => {
    const home = mkdtempSync(join(tmpdir(), 'parmanu-st-'));
    const styles = discoverStyles(makeRepo({ 'a.txt': 'x\n' }), { ANU_HOME: join(home, '.anu') }, home);
    expect(styles.map((s) => s.name)).toEqual(['default', 'explanatory', 'learning']);
    expect(styleSection(findStyle(styles, 'default'))).toBe('');
    expect(styleSection(findStyle(styles, 'Explanatory'))).toStartWith('# Output style: explanatory\n');
    expect(findStyle(styles, 'nope')).toBeUndefined();
  });

  test('style files from the project and home; a built-in name is not replaced', () => {
    const root = makeRepo({ 'a.txt': 'x\n' });
    const home = mkdtempSync(join(tmpdir(), 'parmanu-st-'));
    mkdirSync(join(root, '.claude', 'output-styles'), { recursive: true });
    writeFileSync(join(root, '.claude', 'output-styles', 'terse.md'), '---\ndescription: one line answers\n---\nAnswer in one line.\n');
    writeFileSync(join(root, '.claude', 'output-styles', 'learning.md'), 'Not this one.\n');
    mkdirSync(join(home, '.anu', 'output-styles'), { recursive: true });
    writeFileSync(join(home, '.anu', 'output-styles', 'pirate.md'), '---\nname: Pirate\n---\nTalk like a pirate.\n');
    const styles = discoverStyles(root, { ANU_HOME: join(home, '.anu') }, home);
    expect(styles.map((s) => s.name)).toEqual(['default', 'explanatory', 'learning', 'terse', 'Pirate']);
    expect(findStyle(styles, 'terse')).toMatchObject({ description: 'one line answers', text: 'Answer in one line.' });
    expect(findStyle(styles, 'learning')).toBe(BUILTIN_STYLES[2]!);
    expect(styleSection(findStyle(styles, 'pirate'))).toBe('# Output style: Pirate\nTalk like a pirate.');
  });
});
