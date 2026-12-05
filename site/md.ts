// A small Markdown renderer for parmanu's docs. It covers what the docs use: headings with GitHub-style ids,
// paragraphs, nested lists, fenced code, pipe tables, block quotes, inline code, links, bold and italics.
// Raw HTML in the source is escaped, so `<name>` placeholders show as text.

export interface Heading { level: number; text: string; id: string }
export interface Doc { title: string; html: string; headings: Heading[]; lead: string }
export type LinkFn = (href: string) => string | null;

export const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const stripTags = (s: string): string =>
  s.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

/** GitHub's heading id: lower case, punctuation dropped, each space a dash. */
export function slug(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");
}

// A key combo: modifiers joined by + to a key, or a named key on its own (Esc, Enter, PageUp...).
const MOD = "(?:Ctrl|Shift|Alt|Cmd|Meta|Option)";
const NAMED = "(?:Esc|Enter|Return|Tab|Space|Backspace|Delete|Home|End|PageUp|PageDown|Up|Down|Left|Right|F\\d{1,2})";
const COMBO = `(?:${MOD}\\+)*${NAMED}|(?:${MOD}\\+)+[A-Za-z0-9@/]`;
const COMBO_ALL = new RegExp(`^(?:${COMBO})$`);
const COMBO_ANY = new RegExp(`(?<![\\w+])(${COMBO})(?![\\w+])`, "g");

/** One key combo as keycaps: Ctrl+C becomes two caps joined by a plus. */
export const keycap = (combo: string): string =>
  `<kbd class="keys">${combo.split("+").map((k) => `<kbd>${esc(k)}</kbd>`).join("+")}</kbd>`;

/** Every key combo in a piece of HTML text as keycaps, leaving tags and code alone. */
export function keycaps(html: string): string {
  let inCode = false;
  return html.split(/(<[^>]+>)/).map((part) => {
    if (part.startsWith("<")) { if (/^<\/?code/.test(part)) inCode = !part.startsWith("</"); return part; }
    return inCode ? part : part.replace(COMBO_ANY, (c) => keycap(c));
  }).join("");
}

/** A code span's kind: a slash command, an environment variable, or plain code. */
function codeSpan(c: string): string {
  if (/^\/[a-z][\w-]*(\s|$)/.test(c)) return `<code class="cmd">${esc(c)}</code>`;
  if (/^ANU_[A-Z0-9_]+$/.test(c)) return `<code class="env">${esc(c)}</code>`;
  return `<code>${esc(c)}</code>`;
}

export function inline(src: string, link: LinkFn = (h) => h): string {
  const codes: string[] = [];
  let s = src.replace(/`([^`]+)`/g, (_, c: string) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text: string, href: string) => {
    const url = link(href.replace(/&amp;/g, "&"));
    return url == null ? text : `<a href="${esc(url)}">${text}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, (_, b: string) => (COMBO_ALL.test(b) ? keycap(b) : `<strong>${b}</strong>`));
  s = s.replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:])/g, '$1<a href="$2">$2</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codeSpan(codes[+i]));
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^(\s*)(```+|~~~+)\s*([\w+-]*)/;
const blank = (l: string) => l.trim() === "";
const indentOf = (l: string) => l.length - l.trimStart().length;
const startsBlock = (l: string) =>
  FENCE.test(l) || /^#{1,6}\s/.test(l) || LIST.test(l) || /^\s*\|/.test(l) || /^>/.test(l);

/** Split a table row on pipes that are outside code spans. */
function cells(row: string): string[] {
  const s = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  const out: string[] = [];
  let cur = "", code = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
    if (c === "`") code = !code;
    if (c === "|" && !code) { out.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

function shellComments(body: string): string {
  return body.split("\n").map((line) => {
    const m = line.match(/^(.*?)((?:^|\s)#\s.*)$/);
    return m ? `${esc(m[1])}<span class="c">${esc(m[2])}</span>` : esc(line);
  }).join("\n");
}

const SHELL_START = /^(anu|parmanu|cd|bun|git|npm|npx|pnpm|curl|export|set|mkdir|ssh|docker|llama-server|python|node)\b/;

/** Shell lines are commands, each shown after a prompt the copy button leaves out; comment lines stay comments. */
function shellLines(body: string): string {
  return body.split("\n").map((line) => {
    if (/^\s*#/.test(line)) return `<span class="c">${esc(line)}</span>`;
    if (!line.trim()) return "";
    const m = line.match(/^(.*?)((?:^|\s)#\s.*)$/);
    return `<span class="ln">${m ? `${esc(m[1])}<span class="c">${esc(m[2])}</span>` : esc(line)}</span>`;
  }).join("\n");
}

/** JSON with its keys, strings and literals marked, and // comments as comments. */
function jsonTokens(body: string): string {
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(\/\/.*$)|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?\b)/gm;
  let out = "", at = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(body)); ) {
    out += esc(body.slice(at, m.index));
    if (m[1]) out += m[2] ? `<span class="k">${esc(m[1])}</span>${m[2]}` : `<span class="s">${esc(m[1])}</span>`;
    else if (m[3]) out += `<span class="c">${esc(m[3])}</span>`;
    else out += `<span class="n">${esc(m[0])}</span>`;
    at = m.index + m[0].length;
  }
  return out + esc(body.slice(at));
}

function codeBlock(body: string, lang: string): string {
  const first = body.split("\n").find((l) => l.trim()) ?? "";
  const kind = /^(sh|bash|shell|console|powershell)$/.test(lang) || (!lang && SHELL_START.test(first)) ? "shell"
    : lang === "json" || lang === "jsonc" || (!lang && /^\s*[{[]/.test(first)) ? "json"
    : lang;
  const html = kind === "shell" ? shellLines(body)
    : kind === "json" ? jsonTokens(body)
    : !lang ? shellComments(body) : esc(body);
  const label = kind ? `<span class="code-lang">${esc(kind)}</span>` : "";
  return `<div class="code${kind === "shell" ? " term" : ""}">${label}<pre><code${kind ? ` class="lang-${esc(kind)}"` : ""}>${html}</code></pre></div>`;
}

interface Ctx { link: LinkFn; headings: Heading[]; ids: Map<string, number>; title: string; lead: string }

function blocks(lines: string[], ctx: Ctx, top: boolean): string {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (blank(l)) { i++; continue; }

    const fence = l.match(FENCE);
    if (fence) {
      const pad = fence[1].length, body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith(fence[2])) {
        body.push(lines[i].slice(Math.min(pad, indentOf(lines[i]))));
        i++;
      }
      i++;
      out.push(codeBlock(body.join("\n"), fence[3]));
      continue;
    }

    const h = l.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      const level = h[1].length, text = h[2];
      i++;
      if (level === 1 && top && !ctx.title) { ctx.title = stripTags(inline(text)); continue; }
      const base = slug(stripTags(inline(text)));
      const n = ctx.ids.get(base) ?? 0;
      ctx.ids.set(base, n + 1);
      const id = n ? `${base}-${n}` : base;
      const html = inline(text, ctx.link);
      ctx.headings.push({ level, text: stripTags(html), id });
      out.push(`<h${level} id="${id}"><a class="anchor" href="#${id}">${html}</a></h${level}>`);
      continue;
    }

    if (/^\s*\|/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = cells(l);
      const align = cells(lines[i + 1]).map((c) => (c.endsWith(":") ? (c.startsWith(":") ? "center" : "right") : ""));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      // A column headed Key or Keys shows its keys as keycaps.
      const keyCol = head.findIndex((c) => /^keys?$/i.test(c.trim()));
      const td = (tag: string, c: string, k: number) => {
        const html = inline(c, ctx.link);
        return `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ""}>${tag === "td" && k === keyCol ? keycaps(html) : html}</${tag}>`;
      };
      // A row whose first cell is a slash command or a variable gets an id, so the page receipt can link to it.
      const rowId = (r: string[]) => {
        const m = r[0]?.match(/^`(\/[a-z][\w-]*)[^`]*`/) ?? r[0]?.match(/^`(ANU_[A-Z0-9_]+)`/);
        if (!m) return "";
        const id = (m[1].startsWith("/") ? "cmd-" + m[1].slice(1) : "env-" + m[1]).toLowerCase();
        if (ctx.ids.has(id)) return "";
        ctx.ids.set(id, 1);
        return ` id="${id}"`;
      };
      out.push(`<div class="table"><table><thead><tr>${head.map((c, k) => td("th", c, k)).join("")}</tr></thead><tbody>` +
        rows.map((r) => `<tr${rowId(r)}>${r.map((c, k) => td("td", c, k)).join("")}</tr>`).join("") + `</tbody></table></div>`);
      continue;
    }

    if (/^>/.test(l)) {
      const q: string[] = [];
      while (i < lines.length && /^>/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${blocks(q, ctx, false)}</blockquote>`);
      continue;
    }

    if (LIST.test(l)) {
      const block: string[] = [];
      while (i < lines.length) {
        const x = lines[i];
        if (blank(x)) {
          let j = i + 1;
          while (j < lines.length && blank(lines[j])) j++;
          if (j < lines.length && (LIST.test(lines[j]) || indentOf(lines[j]) > indentOf(block[0]))) { block.push(""); i++; continue; }
          break;
        }
        if (!LIST.test(x) && indentOf(x) <= indentOf(block[0] ?? x) && (startsBlock(x) || block[block.length - 1] === "")) break;
        block.push(x);
        i++;
      }
      out.push(list(block, ctx));
      continue;
    }

    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { out.push("<hr>"); i++; continue; }

    const para = [l.trim()];
    i++;
    while (i < lines.length && !blank(lines[i]) && !startsBlock(lines[i])) para.push(lines[i++].trim());
    const html = inline(para.join(" "), ctx.link);
    if (top && !ctx.lead) ctx.lead = stripTags(html);
    out.push(`<p>${html}</p>`);
  }
  return out.join("\n");
}

function list(block: string[], ctx: Ctx): string {
  const first = block[0].match(LIST)!;
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items: string[][] = [];
  let pad = 0;
  for (const l of block) {
    const m = l.match(LIST);
    if (m && m[1].length === base) {
      pad = base + m[2].length + 1;
      items.push([m[3]]);
      continue;
    }
    items[items.length - 1].push(l.slice(Math.min(pad, indentOf(l))));
  }
  // A list is loose (items keep their <p>) when a blank line sits inside an item, not just after it.
  const loose = items.some((it) => {
    const k = it.indexOf("");
    return k >= 0 && it.slice(k).some((x) => x !== "");
  });
  const lis = items.map((it) => {
    let html = blocks(it, ctx, false);
    if (!loose) html = html.replace(/^<p>([\s\S]*?)<\/p>/, "$1");
    return `<li>${html}</li>`;
  });
  const start = ordered ? parseInt(first[2], 10) : 1;
  return ordered
    ? `<ol${start !== 1 ? ` start="${start}"` : ""}>${lis.join("")}</ol>`
    : `<ul>${lis.join("")}</ul>`;
}

export function md(src: string, link?: LinkFn): Doc {
  const ctx: Ctx = { link: link ?? ((h) => h), headings: [], ids: new Map(), title: "", lead: "" };
  const html = blocks(src.replace(/\r\n?/g, "\n").split("\n"), ctx, true);
  return { title: ctx.title, html, headings: ctx.headings, lead: ctx.lead };
}
