import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Env, settingsHome } from '../config/settings';
import { DARK, LIGHT, type Token } from './theme';

export type Palette = Readonly<Record<Token, string>>;

const HEX = /^#[0-9a-fA-F]{6}$/;

export const themesDir = (env: Env): string => join(settingsHome(env), 'themes');

/**
 * The palette ANU_THEME names: light (the default), dark, or a theme file ~/.anu/themes/<name>.json (else in an
 * installed package's themes folder, `dirs`) such as
 * { "base": "dark", "colors": { "cite": "#4493f8" } }. Colours it does not set come from its base (light when not
 * given). A theme that cannot be used falls back to light with a warning; a bad colour is skipped with one.
 */
export function loadTheme(env: Env, dirs: string[] = []): { palette: Palette; warnings: string[] } {
  const name = (env.ANU_THEME ?? '').trim() || 'light';
  if (name === 'light') return { palette: LIGHT, warnings: [] };
  if (name === 'dark') return { palette: DARK, warnings: [] };
  if (!/^[\w-]+$/.test(name)) return { palette: LIGHT, warnings: [`theme ${name}: a theme name is letters, digits, - and _; using light`] };
  const path = [themesDir(env), ...dirs].map((d) => join(d, `${name}.json`)).find((p) => existsSync(p)) ?? join(themesDir(env), `${name}.json`);
  if (!existsSync(path)) return { palette: LIGHT, warnings: [`theme ${name}: no file ${path}; using light`] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return { palette: LIGHT, warnings: [`${path}: not valid JSON (${(e as Error).message}); using light`] };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { palette: LIGHT, warnings: [`${path}: expected a JSON object; using light`] };
  const o = raw as { base?: unknown; colors?: unknown };
  const warnings: string[] = [];
  if (o.base !== undefined && o.base !== 'light' && o.base !== 'dark') warnings.push(`${path}: base is light or dark; using light`);
  const palette: Record<Token, string> = { ...(o.base === 'dark' ? DARK : LIGHT) };
  const colors = o.colors && typeof o.colors === 'object' && !Array.isArray(o.colors) ? (o.colors as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(colors)) {
    if (!(k in palette)) warnings.push(`${path}: unknown colour ${k}`);
    else if (typeof v !== 'string' || !HEX.test(v)) warnings.push(`${path}: ${k}: expected #rrggbb`);
    else palette[k as Token] = v;
  }
  return { palette, warnings };
}
