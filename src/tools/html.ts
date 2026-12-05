/** A web page's HTML as plain markdown: headings, links, lists and code kept, scripts, styles and tags dropped. */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', copy: '©' };

/** &amp;, &#39; and &#x27; as their characters; an unknown entity stays as written. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** The page's <title>, decoded, or ''. */
export function htmlTitle(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? decodeEntities(m[1]!).replace(/\s+/g, ' ').trim() : '';
}

const strip = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/** A link's target made absolute against the page, or null for javascript: and fragment-only links. */
function absolute(href: string, base?: string): string | null {
  const h = decodeEntities(href.trim());
  if (!h || h.startsWith('#') || /^javascript:/i.test(h)) return null;
  try {
    return base ? new URL(h, base).href : h;
  } catch {
    return h;
  }
}

export function htmlToMarkdown(html: string, base?: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|head|title|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, '');
  // <pre> keeps its lines: set aside before whitespace is collapsed.
  const pres: string[] = [];
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_m, body: string) => {
    pres.push(decodeEntities(body.replace(/<[^>]+>/g, '')).replace(/^\n+|\s+$/g, ''));
    return `\n\n\u0000${pres.length - 1}\u0000\n\n`;
  });
  s = s
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_m, n: string, t: string) => `\n\n${'#'.repeat(Number(n))} ${strip(t)}\n\n`)
    .replace(/<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, d: string, q: string, t: string) => {
      const text = strip(t);
      const url = absolute(d ?? q ?? '', base);
      return url && text ? `[${text}](${url})` : text;
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code\s*>/gi, (_m, t: string) => `\`${strip(t)}\``)
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_m, _t: string, t: string) => `**${strip(t)}**`)
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|section|article|main|header|footer|nav|aside|ul|ol|table|tr|blockquote|dl|dt|dd|figure|form)\b[^>]*>/gi, '\n\n')
    .replace(/<\/t[dh]\s*>/gi, ' | ')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s)
    .split('\n')
    .map((l) => l.replace(/[ \t\r\f\v ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `\`\`\`\n${pres[Number(i)]}\n\`\`\``);
}
