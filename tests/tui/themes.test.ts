import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cite, highlight, setDepth, setPalette } from '../../src/tui/style';
import { DARK, detectDepth, LIGHT } from '../../src/tui/theme';
import { loadTheme, themesDir } from '../../src/tui/themes';

afterEach(() => {
  setPalette(LIGHT);
  setDepth(detectDepth(process.env));
});

function env(theme: string, file?: string) {
  const e = { ANU_HOME: mkdtempSync(join(tmpdir(), 'parmanu-theme-')), ANU_THEME: theme };
  if (file !== undefined) {
    mkdirSync(themesDir(e), { recursive: true });
    writeFileSync(join(themesDir(e), `${theme}.json`), file);
  }
  return e;
}

describe('themes', () => {
  test('light is the default; dark is built in', () => {
    expect(loadTheme({})).toEqual({ palette: LIGHT, warnings: [] });
    expect(loadTheme({ ANU_THEME: 'dark' })).toEqual({ palette: DARK, warnings: [] });
  });

  test('a theme file sets colours over its base', () => {
    const t = loadTheme(env('ocean', JSON.stringify({ base: 'dark', colors: { cite: '#4493f8' } })));
    expect(t.warnings).toEqual([]);
    expect(t.palette).toEqual({ ...DARK, cite: '#4493f8' });
  });

  test('bad colours are skipped with a warning; the rest still apply', () => {
    const e = env('odd', JSON.stringify({ colors: { cite: 'blue', nope: '#000000', pass: '#00ff00' } }));
    const t = loadTheme(e);
    const path = join(themesDir(e), 'odd.json');
    expect(t.palette).toEqual({ ...LIGHT, pass: '#00ff00' });
    expect(t.warnings).toEqual([`${path}: cite: expected #rrggbb`, `${path}: unknown colour nope`]);
  });

  test('a theme that cannot be used falls back to light', () => {
    for (const e of [env('missing'), env('broken', '{oops'), env('list', '[1]'), { ANU_THEME: '../etc' }]) {
      const t = loadTheme(e);
      expect(t.palette).toBe(LIGHT);
      expect(t.warnings.length).toBe(1);
    }
  });

  test('setPalette changes what the styles draw', () => {
    setDepth('truecolor');
    expect(cite('x')).toBe('\x1b[38;2;42;120;214mx\x1b[39m');
    setPalette(DARK);
    expect(cite('x')).toBe('\x1b[38;2;57;135;229mx\x1b[39m');
    // The highlighter keeps its dark ink on a dark theme.
    expect(highlight('x')).toBe('\x1b[48;2;245;217;10;38;2;31;35;40mx\x1b[39;49m');
  });
});
