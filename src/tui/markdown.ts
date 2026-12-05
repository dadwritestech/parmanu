import { bold, cite, dim, italic, muted, underline } from './style';
import { wrap } from './width';

/** Inline markdown: `code`, **bold**, *italic*, [text](url). */
export function inline(s: string): string {
  const codes: string[] = [];
  let out = s.replace(/`([^`]+)`/g, (_m, c: string) => {
    codes.push(cite(c));
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out
    .replace(/\*\*([^*]+)\*\*/g, (_m, t: string) => bold(t))
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?=[^*\w]|$)/g, (_m, pre: string, t: string) => pre + italic(t))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, t: string, u: string) => `${underline(t)} ${muted(`(${u})`)}`);
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codes[Number(i)]!);
}

/** Wraps text to width with a first-line prefix and a hanging indent for the rest. */
function hang(text: string, width: number, first: string, rest: string): string[] {
  const lines = wrap(text, Math.max(1, width - rest.length));
  return lines.map((l, i) => (i === 0 ? first : rest) + l);
}

/**
 * Renders markdown to terminal lines no wider than width: headings, lists, code fences, quotes, paragraphs.
 * Unknown syntax is shown as written.
 */
export function renderMarkdown(text: string, width: number): string[] {
  const out: string[] = [];
  const src = text.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(...wrap(inline(para.join(' ')), width));
    para = [];
  };
  for (let i = 0; i < src.length; i++) {
    const line = src[i]!;
    const fence = /^\s*```\s*([\w+-]*)/.exec(line);
    if (fence) {
      flush();
      out.push(muted(`┌ ${fence[1] || 'code'}`));
      i++;
      while (i < src.length && !/^\s*```/.test(src[i]!)) {
        for (const l of wrap(src[i]!.replace(/\t/g, '  '), Math.max(1, width - 2))) out.push(muted('│ ') + l);
        i++;
      }
      out.push(muted('└'));
      continue;
    }
    if (!line.trim()) {
      flush();
      if (out.length && out.at(-1) !== '') out.push('');
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      out.push(...wrap(bold(inline(h[2]!)), width));
      continue;
    }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const indent = ' '.repeat(Math.min(li[1]!.length, 8));
      const mark = /\d/.test(li[2]!) ? `${li[2]} ` : '• ';
      out.push(...hang(inline(li[3]!), width, indent + mark, indent + ' '.repeat(mark.length)));
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) {
      flush();
      out.push(...hang(dim(inline(q[1]!)), width, muted('│ '), muted('│ ')));
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push(muted('─'.repeat(Math.min(width, 40))));
      continue;
    }
    para.push(line.trim());
  }
  flush();
  while (out.at(-1) === '') out.pop();
  return out;
}
