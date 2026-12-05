const PATTERNS: RegExp[] = [
  /\brm\s+(-\w*\s+)*-\w*[rR]\w*\b/, // rm -r, rm -rf, rm -fr, rm -f -r
  /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+clean\s+-\w*f/,
  /\bgit\s+checkout\s+(--\s+)?\.(\s|$)/,
  /\bgit\s+push\b.*(--force\b|\s-f\b)/,
  /\bmkfs\b/,
  /\bdd\s+.*\bof=/,
  /\bRemove-Item\b.*-Recurse/i,
  /\b(del|rmdir|rd)\s+\/s\b/i,
  /\bchmod\s+-R\s+777\b/,
];

export function isDestructive(cmd: string): boolean {
  return PATTERNS.some((p) => p.test(cmd));
}
