// What a rendered docs page offers, read back out of its HTML: the slash commands, key combos and
// environment variables it documents, each linked to the place it first appears. The page receipt
// is built from this, so it changes whenever the docs do.
import { esc, stripTags } from "./md.ts";

export type Item = { label: string; href: string };
export type Inventory = { cmds: Item[]; keys: Item[]; envs: Item[] };

export function inventory(html: string): Inventory {
  const inv: Inventory = { cmds: [], keys: [], envs: [] };
  const seen = new Set<string>();
  let at = "";
  const re = /<(?:h[23]|tr) id="([^"]+)"|<code class="(cmd|env)">([^<]+)<\/code>|<kbd class="keys">((?:<kbd>[^<]*<\/kbd>\+?)+)<\/kbd>/g;
  for (let m: RegExpExecArray | null; (m = re.exec(html)); ) {
    if (m[1]) { at = m[1]; continue; }
    const [list, label] = m[2] === "cmd" ? [inv.cmds, m[3].split(/\s/)[0]]
      : m[2] === "env" ? [inv.envs, m[3]]
      : [inv.keys, stripTags(m[4])];
    const key = (m[2] ?? "key") + label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ label: stripTags(label).replace(/&amp;/g, "&"), href: at ? `#${at}` : "" });
  }
  return inv;
}

const MAX = 12;

function row(name: string, items: Item[], cls: string): string {
  if (!items.length) return "";
  const shown = items.slice(0, MAX).map((it) => {
    const label = cls === "keys"
      ? `<kbd class="keys">${it.label.split("+").map((k) => `<kbd>${esc(k)}</kbd>`).join("+")}</kbd>`
      : `<code class="${cls}">${esc(it.label)}</code>`;
    return it.href ? `<a href="${esc(it.href)}">${label}</a>` : label;
  });
  const more = items.length > MAX ? `<span class="more">and ${items.length - MAX} more</span>` : "";
  return `<li><span class="k">${name}</span><b>${items.length}</b></li>` +
    `<li class="chips">${shown.join("")}${more}</li>`;
}

/** A folio of what the page covers, by kind, or nothing when it covers fewer than three things. */
export function pageReceipt(inv: Inventory, source: string, version: string): string {
  const total = inv.cmds.length + inv.keys.length + inv.envs.length;
  if (total < 3) return "";
  return `<aside class="folio page-rc print" aria-label="On this page, by kind">` +
    `<p class="card-head"><code>${esc(source)}</code><span>parmanu ${esc(version)}</span></p><ul class="rc">` +
    row("Commands", inv.cmds, "cmd") + row("Keys", inv.keys, "keys") + row("Environment", inv.envs, "env") +
    `</ul></aside>`;
}

/** Counts for the docs index, such as "13 commands, 6 keys". */
export function tally(inv: Inventory): string {
  const n = (k: number, one: string, many: string) => (k ? `${k} ${k === 1 ? one : many}` : "");
  return [n(inv.cmds.length, "command", "commands"), n(inv.keys.length, "key", "keys"), n(inv.envs.length, "variable", "variables")]
    .filter(Boolean).join(", ");
}
