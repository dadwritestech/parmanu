/** A redirection to `nul` at the start of the text: `>nul`, `2> NUL`, `&>>nul`, `>&nul`, `<nul`. Not nul.txt or nullfile. */
const TO_NUL = /^((?:&>>?|\d*(?:>>|>\||>&|>|<))[ \t]*)nul(?=$|[\s;&|()<>])/i;

/**
 * Models on Windows mix cmd's `2>nul` into bash commands. Git Bash then creates a real file called nul, which Windows
 * tools can hardly delete and which makes `git add` fail (qwen4-35b, click-3902). Points those redirections at
 * /dev/null; quoted text, comments and heredoc bodies stay as they are.
 */
export function nulToDevNull(cmd: string, platform: string = process.platform): string {
  if (platform !== 'win32' || !/nul/i.test(cmd)) return cmd;
  let out = '';
  let i = 0;
  const heredocs: { end: string; tabs: boolean }[] = [];
  const take = (n: number) => {
    out += cmd.slice(i, i + n);
    i += n;
  };
  while (i < cmd.length) {
    const c = cmd[i]!;
    const rest = cmd.slice(i);
    if (c === '\\') take(2);
    else if (c === "'") {
      const close = cmd.indexOf("'", i + 1);
      take(close < 0 ? rest.length : close - i + 1);
    } else if (c === '"') take(/^"(?:\\[\s\S]|[^"\\])*"?/.exec(rest)![0].length);
    else if (c === '#' && (i === 0 || /[\s;&|(]/.test(cmd[i - 1]!))) take(/^[^\n]*/.exec(rest)![0].length);
    else if (c === '\n' && heredocs.length) {
      take(1);
      for (const h of heredocs.splice(0)) {
        while (i < cmd.length) {
          const line = /^[^\n]*\n?/.exec(cmd.slice(i))![0];
          take(line.length);
          const text = line.replace(/\r?\n$/, '');
          if ((h.tabs ? text.replace(/^\t+/, '') : text) === h.end) break;
        }
      }
    } else if (rest.startsWith('<<<')) take(3);
    else if (rest.startsWith('<<')) {
      const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([\w.-]+))/.exec(rest);
      if (m) heredocs.push({ end: m[2] ?? m[3] ?? m[4]!, tabs: m[1] === '-' });
      take(m ? m[0].length : 2);
    } else {
      const m = TO_NUL.exec(rest);
      if (m) {
        out += `${m[1]}/dev/null`;
        i += m[0].length;
      } else take(1);
    }
  }
  return out;
}
