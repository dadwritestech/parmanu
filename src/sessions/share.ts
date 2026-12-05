export interface ShareDeps {
  /** Asks the user; sharing happens only on true. */
  confirm(question: string): Promise<boolean>;
  run?(argv: string[]): Promise<{ code: number; out: string; err: string }>;
}

async function spawn(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(argv, { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
}

/** Uploads a file as a secret GitHub gist with the gh CLI after the user confirms; the gist URL, or null when declined. */
export async function shareGist(file: string, deps: ShareDeps): Promise<string | null> {
  const ok = await deps.confirm(`Upload ${file} as a secret GitHub gist? Anyone with the link can read it.`);
  if (!ok) return null;
  const r = await (deps.run ?? spawn)(['gh', 'gist', 'create', '--secret', '--desc', 'parmanu session', file]);
  if (r.code !== 0) throw new Error(`gh gist create failed: ${r.err.trim() || r.out.trim()}`);
  const url = r.out.trim().split('\n').at(-1)!.trim();
  return url;
}
