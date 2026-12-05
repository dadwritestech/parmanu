import { esc } from "./md.ts";

export const MASCOT =
  `<svg class="mascot" viewBox="0 0 44 18" aria-hidden="true"><rect x="1" y="1" width="42" height="16" rx="8" fill="none" stroke="var(--text-primary)" stroke-width="2"/><circle cx="12" cy="9" r="3.2" fill="var(--parmanu)"/></svg>`;

export const FONTS =
  `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>` +
  `<link href="https://fonts.googleapis.com/css2?family=Tiro+Devanagari+Hindi:ital@0;1&family=Yrsa:ital,wght@0,400;0,500;0,600;1,400&family=Red+Hat+Mono:wght@400;500&display=swap" rel="stylesheet">`;

/** Runs before paint so a saved theme never flashes the other one. */
export const THEME_BOOT =
  `<script>document.documentElement.classList.add("js");try{var t=localStorage.getItem("parmanu-theme");if(t)document.documentElement.dataset.theme=t}catch(e){}</script>`;

const ICON = {
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
  sun: `<svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`,
  moon: `<svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z"/></svg>`,
  menu: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`,
};

export interface Site { version: string; repo: string | null }

/** Where the site is served; canonical links, Open Graph URLs and the sitemap start with it. */
export const ORIGIN = "https://parmanu.dev";

export const NAV: [string, string][] = [
  ["docs", "Docs"],
  ["benchmarks", "Benchmarks"],
  ["models", "Models"],
  ["changelog", "Changelog"],
];

/** The top bar. `root` is the relative path back to the site root ("" or "../" or "../../"). */
export function topBar(root: string, active: string, site: Site): string {
  const r = root || "./";
  const nav = NAV.map(([k, label]) =>
    `<a href="${root}${k}/"${k === active ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  return `<header class="top"><div class="wrap">
<a class="brand" href="${r}" aria-label="parmanu home">${MASCOT}<span class="wm">parmanu</span></a>
<span class="ver">${esc(site.version)}</span>
<nav class="main-nav" aria-label="Main">${nav}${site.repo ? `<a href="${esc(site.repo)}">Source</a>` : ""}</nav>
<div class="tools">
<button class="btn-ghost search-open" type="button" aria-label="Search the docs">${ICON.search}<span class="label">Search the docs</span><kbd>/</kbd></button>
<button class="btn-ghost theme-btn" type="button" aria-label="Switch between light and dark">${ICON.sun}${ICON.moon}</button>
<button class="btn-ghost menu-btn" type="button" aria-label="Menu" aria-expanded="false">${ICON.menu}</button>
</div></div></header>`;
}

export interface PageOpts {
  title: string; desc: string; body: string; root: string; active: string; site: Site;
  /** The page's path from the site root, such as "docs/cli/" ("" for home); none for pages search engines should skip. */
  path?: string;
}

export function layout(o: PageOpts): string {
  const title = o.title === "parmanu" ? "parmanu: a coding agent for small local models" : `${o.title} | parmanu`;
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(o.desc)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(o.desc)}">
<meta property="og:site_name" content="parmanu"><meta property="og:type" content="${o.path === "" ? "website" : "article"}">
<meta property="og:image" content="${ORIGIN}/assets/mascot.svg"><meta name="twitter:card" content="summary">
${o.path === undefined ? `<meta name="robots" content="noindex">` : `<link rel="canonical" href="${ORIGIN}/${esc(o.path)}"><meta property="og:url" content="${ORIGIN}/${esc(o.path)}">`}
<link rel="icon" href="${o.root}assets/mascot.svg" type="image/svg+xml">
${THEME_BOOT}
${FONTS}
<link rel="stylesheet" href="${o.root}assets/style.css">
</head>
<body data-root="${o.root}">
<a class="skip" href="#main">Skip to the content</a>
${topBar(o.root, o.active, o.site)}
<main id="main">${o.body}</main>
<footer class="foot"><div class="wrap">
<span>parmanu ${esc(o.site.version)}, MIT licence</span>
<a href="${o.root}docs/">Docs</a><a href="${o.root}changelog/">Changelog</a><a href="${o.root}benchmarks/">Benchmarks</a>
<span class="end">Built for models on your own GPU.</span>
</div></footer>
<div class="search" hidden role="dialog" aria-modal="true" aria-label="Search the docs"><div class="box">
<input type="search" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off"><ul></ul>
</div></div>
<script src="${o.root}assets/site.js" defer></script>
</body></html>
`;
}
