// A parmanu extension: copy it to .anu/extensions/ (or pass it with --extension) to use it.
// It blocks `rm -rf` on a path outside the project, and adds /rmlog to list what it blocked.

interface Api {
  on(event: 'tool_call', handler: (e: { name: string; args: Record<string, unknown> }) => { block: string } | undefined): void;
  registerCommand(name: string, cmd: { description: string; run(arg: string): void }): void;
  notify(text: string): void;
}

export default function (parmanu: Api) {
  const blocked: string[] = [];
  parmanu.on('tool_call', (e) => {
    if (e.name !== 'bash') return undefined;
    const cmd = String(e.args.cmd ?? '');
    if (!/\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/.test(cmd)) return undefined;
    if (!/\s(\/|~|\.\.)/.test(cmd)) return undefined;
    blocked.push(cmd);
    return { block: 'rm -rf outside the project is blocked by block-rm-rf.ts' };
  });
  parmanu.registerCommand('rmlog', {
    description: 'the rm -rf commands block-rm-rf blocked',
    run: () => parmanu.notify(blocked.length ? blocked.join('\n') : 'Nothing blocked yet.'),
  });
}
