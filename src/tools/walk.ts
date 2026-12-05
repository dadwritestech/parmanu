export const IGNORED = /(^|\/)(\.git|node_modules|\.anu|target|build|dist|__pycache__|\.venv|\.gradle)(\/|$)/;

export function listFiles(root: string, limit = 5000): string[] {
  const out: string[] = [];
  for (const p of new Bun.Glob('**/*').scanSync({ cwd: root, onlyFiles: true, dot: true })) {
    const rel = p.replaceAll('\\', '/');
    if (IGNORED.test(rel)) continue;
    out.push(rel);
    if (out.length >= limit) break;
  }
  return out.sort();
}
