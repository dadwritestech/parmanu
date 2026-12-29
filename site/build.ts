#!/usr/bin/env bun
// Builds the parmanu website into site/dist. No dependencies: the Markdown renderer, the layout and the pages are
// all in this folder. Everything the site says about the CLI is read from the source tree when it builds:
//   bun site/build.ts [--src <parmanu checkout>] [--out <dir>]
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { esc, md, stripTags, type Heading } from "./md.ts";
import { layout, MASCOT, ORIGIN, type Site } from "./layout.ts";
import { inventory, pageReceipt, tally } from "./docmeta.ts";
import { replay } from "./replay.ts";
import { changelog, home, ledgerReceipt, models, releases, sitemap, type Commit, type DocLink } from "./pages.ts";

const here = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const SRC = resolve(arg("--src") ?? join(here, ".."));
const OUT = resolve(arg("--out") ?? join(here, "dist"));

/** Set this to the public repository's URL once there is one; the install steps then start with a clone. */
const REPO: string | null = "https://github.com/dadwritestech/parmanu";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n?/g, "\n");
const pkg = JSON.parse(read(join(SRC, "package.json")));
const site: Site = { version: pkg.version, repo: REPO };

/* ---------------- docs ---------------- */

interface Page { slug: string; source: string; text: string }

// README sections that become their own docs pages.
const README_PAGES: [string, string[]][] = [
  ["install", ["Install", "First run"]],
  ["sessions", ["Sessions"]],
  ["models-and-providers", ["Models and providers"]],
  ["terminal", ["Terminal"]],
];

const GROUPS: [string, string[]][] = [
  ["Get started", ["install", "quickstart", "sessions", "models-and-providers"]],
  ["Reference", ["cli", "settings"]],
  ["In the chat", ["chat", "permissions", "agents", "web", "terminal"]],
  ["Without the chat", ["headless", "learn"]],
  ["Extend it", ["hooks", "extensions", "packages", "mcp"]],
  ["Providers", ["cloud"]],
];

function readmeSections(): Map<string, string> {
  const map = new Map<string, string>();
  const parts = read(join(SRC, "README.md")).split(/^## /m).slice(1);
  for (const p of parts) {
    const nl = p.indexOf("\n");
    map.set(p.slice(0, nl).trim(), p.slice(nl + 1));
  }
  return map;
}

function loadPages(): Page[] {
  const pages: Page[] = [];
  const sections = readmeSections();
  for (const [slug, names] of README_PAGES) {
    const found = names.filter((n) => sections.has(n));
    if (!found.length) continue;
    const text = found.length === 1
      ? `# ${found[0]}\n\n${sections.get(found[0])}`
      : `# ${found[0]}\n\n` + found.map((n, i) => (i ? `## ${n}\n\n` : "") + sections.get(n)).join("\n");
    pages.push({ slug, source: "README.md", text });
  }
  // blog-*.md are posts, not reference docs.
  for (const f of readdirSync(join(SRC, "docs")).filter((f) => f.endsWith(".md") && !f.startsWith("blog-")).sort()) {
    pages.push({ slug: f.replace(/\.md$/, ""), source: `docs/${f}`, text: read(join(SRC, "docs", f)) });
  }
  return pages;
}

/** Links in the docs point at .md files; on the site they point at pages. Links the site has no page for are dropped. */
function linker(root: string, slugs: Set<string>) {
  return (href: string): string | null => {
    if (/^(https?:|mailto:)/.test(href)) return href;
    if (href.startsWith("#")) return href;
    const m = href.match(/^(?:\.\/)?(?:docs\/)?([\w-]+)\.md(#.*)?$/);
    if (m && slugs.has(m[1])) return `${root}docs/${m[1]}/${m[2] ?? ""}`;
    if (/^(\.\.\/)?README\.md$/.test(href)) return `${root}docs/`;
    return null;
  };
}

/* ---------------- write helpers ---------------- */

/** The pages search engines should know about: every index.html written. */
const indexed: string[] = [];

function emit(path: string, html: string) {
  if (path.endsWith("index.html")) indexed.push(path.replace(/index\.html$/, ""));
  const file = join(OUT, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, html);
}

function sectionText(html: string): Map<string, string> {
  const out = new Map<string, string>();
  const parts = html.split(/(?=<h[23] id=")/);
  for (const p of parts) {
    const id = p.match(/^<h[23] id="([^"]+)"/)?.[1];
    if (!id) continue;
    const body = stripTags(p.replace(/^<h[23][^>]*>[\s\S]*?<\/h[23]>/, "")).replace(/\s+/g, " ").trim();
    out.set(id, body.slice(0, 140));
  }
  return out;
}

/* ---------------- build ---------------- */

// The build overwrites what it writes and deletes nothing; clear site/dist by hand if a page was removed.
mkdirSync(OUT, { recursive: true });
cpSync(join(here, "assets"), join(OUT, "assets"), { recursive: true });
// parmanu.dev/install.sh and /install.ps1, served as text so `curl | sh` and `irm | iex` read them as scripts.
for (const f of ["install.sh", "install.ps1"]) cpSync(join(here, "install", f), join(OUT, f));
writeFileSync(join(OUT, "_headers"),
  ["/install.sh", "/install.ps1"].map((p) => `${p}\n  Content-Type: text/plain; charset=utf-8\n  Cache-Control: public, max-age=300\n`).join(""));
writeFileSync(join(OUT, "assets", "mascot.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" ${MASCOT.slice(5)}`
    .replace(/ class="mascot"| aria-hidden="true"/g, "")
    .replace(/var\(--text-primary\)/g, "#211d18").replace(/var\(--parmanu\)/g, "#c5302a"));

const pages = loadPages();
const bySlug = new Map(pages.map((p) => [p.slug, p]));
const slugs = new Set(bySlug.keys());

// Sidebar order: the groups above, then any new docs page in "More".
const groups = GROUPS.map(([g, ss]) => [g, ss.filter((s) => slugs.has(s))] as [string, string[]]);
const placed = new Set(groups.flatMap(([, ss]) => ss));
const more = [...slugs].filter((s) => !placed.has(s));
if (more.length) groups.push(["More", more]);
const order = groups.flatMap(([, ss]) => ss);

const DOC_ROOT = "../../";
const rendered = new Map(order.map((s) => [s, md(bySlug.get(s)!.text, linker(DOC_ROOT, slugs))]));
const titleOf = (s: string) => rendered.get(s)!.title || s;

function sidebar(active: string): string {
  return `<aside class="side" aria-label="Docs"><button class="side-toggle" type="button" aria-expanded="false">Docs pages</button>` +
    groups.map(([g, ss]) => `<div class="grp"><h4>${esc(g)}</h4><ul>${ss.map((s) =>
      `<li><a href="${DOC_ROOT}docs/${s}/"${s === active ? ' aria-current="page"' : ""}>${esc(titleOf(s))}</a></li>`).join("")}</ul></div>`).join("") +
    `</aside>`;
}

function toc(hs: Heading[]): string {
  const items = hs.filter((h) => h.level === 2 || h.level === 3);
  if (items.length < 2) return `<aside class="toc"></aside>`;
  return `<aside class="toc" aria-label="On this page"><p>On this page</p><ul>${items.map((h) =>
    `<li class="l${h.level}"><a href="#${h.id}">${esc(h.text)}</a></li>`).join("")}</ul></aside>`;
}

const search: { p: string; h: string; u: string; x: string }[] = [];

order.forEach((s, i) => {
  const d = rendered.get(s)!;
  const prev = order[i - 1], next = order[i + 1];
  const pager = `<nav class="pager" aria-label="Previous and next">` +
    (prev ? `<a class="prev" href="${DOC_ROOT}docs/${prev}/"><small>Previous</small>${esc(titleOf(prev))}</a>` : "") +
    (next ? `<a class="next" href="${DOC_ROOT}docs/${next}/"><small>Next</small>${esc(titleOf(next))}</a>` : "") + `</nav>`;
  // The page receipt goes after the lead paragraph.
  const rc = pageReceipt(inventory(d.html), bySlug.get(s)!.source, site.version);
  const cut = d.html.startsWith("<p>") ? d.html.indexOf("</p>") + 4 : 0;
  const html = d.html.slice(0, cut) + rc + d.html.slice(cut);
  const body = `<div class="wrap docs">${sidebar(s)}<article class="prose"><h1>${esc(d.title)}</h1>${html}${pager}` +
    `<p class="src">This page is built from <code>${esc(bySlug.get(s)!.source)}</code> in parmanu ${esc(site.version)}.</p></article>${toc(d.headings)}</div>`;
  emit(`docs/${s}/index.html`, layout({ title: d.title, desc: d.lead || d.title, body, root: DOC_ROOT, active: "docs", site, path: `docs/${s}/` }));
  search.push({ p: d.title, h: d.title, u: `docs/${s}/`, x: d.lead.slice(0, 140) });
  const texts = sectionText(d.html);
  for (const h of d.headings) search.push({ p: d.title, h: h.text, u: `docs/${s}/#${h.id}`, x: texts.get(h.id) ?? "" });
});

const docLinks: DocLink[] = order.map((s) => ({ slug: s, title: titleOf(s), lead: rendered.get(s)!.lead, inv: inventory(rendered.get(s)!.html) }));
const groupOf = new Map(groups.flatMap(([g, ss]) => ss.map((s) => [s, g] as const)));
for (const d of docLinks) d.group = groupOf.get(d.slug);

// Docs index: the README's opening, then every page by group.
{
  const readme = read(join(SRC, "README.md"));
  const intro = md(readme.slice(Math.max(0, readme.search(/^# /m)), readme.search(/^## /m)), linker("../", slugs)); // from the title: skip the logo and badges above it
  const body = `<div class="wrap docs">${sidebar("").replaceAll(DOC_ROOT, "../")}<article class="prose"><h1>parmanu docs</h1>${intro.html}` +
    groups.map(([g, ss]) => `<h2 id="${g.toLowerCase().replace(/\s+/g, "-")}">${esc(g)}</h2><ul class="index">${ss.map((s) =>
      { const t = tally(inventory(rendered.get(s)!.html));
        return `<li><a href="${s}/"><span>${esc(titleOf(s))}</span><small>${t ? esc(t) : "read"}</small></a><p>${esc(rendered.get(s)!.lead)}</p></li>`; }).join("")}</ul>`).join("") +
    `</article><aside class="toc"></aside></div>`;
  emit("docs/index.html", layout({ title: "Docs", desc: intro.lead, body, root: "../", active: "docs", site, path: "docs/" }));
}

// Releases, from the commits.
const rels = (() => {
  const git = Bun.spawnSync(["git", "-C", SRC, "log", "--format=%h%x09%ad%x09%s", "--date=short"]);
  const commits: Commit[] = git.exitCode === 0
    ? git.stdout.toString().trim().split("\n").map((l) => { const [hash, date, subject] = l.split("\t"); return { hash, date, subject }; })
    : [];
  // A release is the commit that changed package.json's version; read the new version from that commit's file.
  const bumps = Bun.spawnSync(["git", "-C", SRC, "log", "--format=%h", "-G", '"version":', "--", "package.json"]);
  if (bumps.exitCode === 0) {
    const versions = new Map<string, string>();
    for (const h of bumps.stdout.toString().trim().split("\n").filter(Boolean)) {
      const show = Bun.spawnSync(["git", "-C", SRC, "show", `${h}:package.json`]);
      try { versions.set(h, JSON.parse(show.stdout.toString()).version); } catch {}
    }
    for (const c of commits) c.version = versions.get(c.hash);
  }
  return releases(commits);
})();

// Home.
{
  const ledgerFile = join(here, "session.jsonl");
  const ledger = existsSync(ledgerFile) ? ledgerReceipt(read(ledgerFile)) : "";
  const runFile = join(here, "session-9b.jsonl");
  const run = existsSync(runFile) ? replay(read(runFile)) : "";
  emit("index.html", layout({
    title: "parmanu", root: "", active: "", site, path: "",
    desc: "A coding agent for small local models. parmanu makes a 9B model plan, run your checks, and ask for help instead of guessing.",
    body: home({ root: "", ledger, replay: run, docs: docLinks, repo: REPO, version: site.version, releases: rels }),
  }));
}

// Models.
emit("models/index.html", layout({
  title: "Models", root: "../", active: "models", site, path: "models/", body: models("../"),
  desc: "The local models parmanu has been measured with, what each scored, and the GPU each needs.",
}));

// Changelog.
emit("changelog/index.html", layout({
  title: "Changelog", root: "../", active: "changelog", site, path: "changelog/", body: changelog(rels),
  desc: "What each parmanu release added.",
}));

// Benchmarks: each report inlined into a page. Their CSS is scoped under .viz-root and their class names avoid the
// site's, so a report and the site share one document: one theme toggle, one header, section links that scroll the page.
const BENCH_PAGES = [
  { file: "benchmarks-index.html", path: "benchmarks/", title: "Benchmarks",
    desc: "Every parmanu benchmark: small local models and harnesses on the same GPU, with Claude as the reference." },
  { file: "benchmarks.html", path: "benchmarks/polyglot/", title: "Benchmarks: Aider polyglot",
    desc: "parmanu against Claude Code, opencode, pi and aider on the Aider polyglot benchmark, same model, same server, same limits." },
  { file: "benchmarks-real.html", path: "benchmarks/real/", title: "Benchmarks: real changes in existing projects",
    desc: "Changes that open-source projects merged, redone by local models with parmanu and pi and checked by hand, against Claude Haiku 5.5." },
  { file: "benchmarks-models.html", path: "benchmarks/models/", title: "Benchmarks: small local models against Claude Haiku",
    desc: "Nine whole apps from one prompt, hand-checked: parmanu, pi and Claude Code on Qwen models from 4B to 35B, against Claude Haiku." },
  { file: "benchmarks-apps.html", path: "benchmarks/apps/", title: "Benchmarks: whole apps at 9B",
    desc: "parmanu, pi and opencode build nine whole apps from one prompt on Qwen3.5 9B, every app checked by hand." },
];
for (const b of BENCH_PAGES) {
  const report = read(join(here, b.file));
  const css = report.match(/<style>([\s\S]*?)<\/style>/)?.[1];
  const body = report.match(/<body>([\s\S]*?)<\/body>/)?.[1];
  if (!css || !body) throw new Error(`${b.file}: no <style> or <body>`);
  // The report's own brand row and theme button are for the standalone file; the site header has both.
  const inline = body.replace(/<!--standalone-->[\s\S]*?<!--\/standalone-->/g, "");
  const root = "../".repeat(b.path.split("/").filter(Boolean).length);
  emit(`${b.path}index.html`, layout({
    title: b.title, root, active: "benchmarks", site, path: b.path, desc: b.desc,
    body: `<style>${css.replace(/^body\{margin:0\}$/m, "")}</style>\n<div class="bench">${inline}</div>`,
  }));
}

// Not found.
emit("404.html", layout({
  title: "Page not found", root: "/", active: "", site, desc: "Page not found.",
  body: `<div class="wrap"><div class="page"><h1>No page here.</h1><p class="lede">The docs may have moved. Search them with <kbd>/</kbd>, or start from the <a href="/docs/">docs index</a>.</p></div></div>`,
}));

writeFileSync(join(OUT, "search.json"), JSON.stringify(search));
writeFileSync(join(OUT, "sitemap.xml"), sitemap(indexed));
writeFileSync(join(OUT, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
console.log(`site: ${order.length} docs pages, ${search.length} search entries, parmanu ${site.version} -> ${OUT}`);
