import { bold, highlight, muted } from './style';

/** 'local' for a server on this machine, else its host name. */
export function where(baseUrl: string): string {
  let host = '';
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return baseUrl;
  }
  return ['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0'].includes(host) ? 'local' : host;
}

/**
 * The startup banner: the receipt slip with two square eyes, a highlighted line and a torn bottom edge
 * (identity spec, "Mascot"). The wordmark is lowercase parmanu in ink. ANU_QUIET_STARTUP=1 hides it.
 */
export function banner(model: string, baseUrl: string): string[] {
  return [
    muted('┌──────┐'),
    `${muted('│')} ▪  ▪ ${muted('│')} ${bold('parmanu')}`,
    `${muted('│')} ${highlight('════')} ${muted('│')} ${model}, ${where(baseUrl)}`,
    muted('└╱╲╱╲╱╲┘'),
  ];
}
