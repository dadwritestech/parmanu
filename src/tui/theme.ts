/**
 * The parmanu identity, direction C "receipts".
 * Every colour the TUI shows comes from these tokens. Ink is the terminal's own foreground, so the TUI reads on light
 * and dark terminals alike; the accents are drawn in truecolor when the terminal supports it, else from the 256-colour
 * palette, else not at all (NO_COLOR).
 */

export type Token = 'ink' | 'ink2' | 'ink3' | 'paper' | 'slip' | 'rule' | 'cite' | 'highlight' | 'highlightTint' | 'void' | 'pass';

export const LIGHT: Readonly<Record<Token, string>> = {
  ink: '#1f2328',
  ink2: '#4b525a',
  ink3: '#7c838b',
  paper: '#ffffff',
  slip: '#f4f5f7',
  rule: '#e3e5e8',
  cite: '#2a78d6',
  highlight: '#f5d90a',
  highlightTint: '#fcf3b0',
  void: '#d1343f',
  pass: '#1baf7a',
};

export const DARK: Readonly<Record<Token, string>> = {
  ink: '#eef0f2',
  ink2: '#b9bfc6',
  ink3: '#858c94',
  paper: '#181b1f',
  slip: '#22262b',
  rule: '#30353b',
  cite: '#3987e5',
  highlight: '#f5d90a',
  highlightTint: '#3d3814',
  void: '#e5555f',
  pass: '#199e70',
};

/** The spec's 256-colour fallback for the tokens the TUI draws. */
export const XTERM256: Readonly<Partial<Record<Token, number>>> = {
  ink: 235,
  ink2: 243,
  ink3: 245,
  rule: 250,
  cite: 33,
  highlight: 220,
  void: 167,
  pass: 36,
};

export type Depth = 'truecolor' | '256' | 'none';

/** How many colours the terminal shows, from the environment alone. */
export function detectDepth(env: Record<string, string | undefined>): Depth {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return 'none';
  if (env.TERM === 'dumb') return 'none';
  const ct = (env.COLORTERM ?? '').toLowerCase();
  if (ct === 'truecolor' || ct === '24bit') return 'truecolor';
  if (env.WT_SESSION) return 'truecolor'; // Windows Terminal
  if (['vscode', 'WezTerm', 'iTerm.app', 'ghostty'].includes(env.TERM_PROGRAM ?? '')) return 'truecolor';
  if ((env.TERM ?? '').includes('direct')) return 'truecolor';
  return '256';
}

const rgb = (hex: string): [number, number, number] => {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** The SGR parameters that set token t as the foreground (bg=false) or background (bg=true). '' when not drawn. */
export function sgrFor(t: Token, depth: Depth, bg = false, palette: Readonly<Record<Token, string>> = LIGHT): string {
  if (depth === 'none') return '';
  if (depth === 'truecolor') return `${bg ? 48 : 38};2;${rgb(palette[t]).join(';')}`;
  const n = XTERM256[t];
  return n === undefined ? '' : `${bg ? 48 : 38};5;${n}`;
}
