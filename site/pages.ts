import { esc } from "./md.ts";
import { tally, type Inventory } from "./docmeta.ts";

/* ---------------- the ledger receipt ---------------- */

interface Ev { [k: string]: any }

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const words = (gate: string) => gate.replace(/_/g, " ");

/** Short list of what a capsule did: "read a.js, b.js (3 times)", "write a.js", "run the tests". */
function actions(calls: Ev[]): string {
  const out: { verb: string; obj: string; n: number }[] = [];
  for (const c of calls) {
    if (/^submit_/.test(c.name)) continue;
    const verb = c.name === "bash" ? "run" : c.name;
    const obj = c.name === "bash" ? (/anu-test/.test(c.args?.cmd ?? "") ? "the tests" : c.args?.cmd ?? "") : c.args?.path ?? "";
    const last = out[out.length - 1];
    if (last && last.verb === verb && last.obj === obj) last.n++;
    else out.push({ verb, obj, n: 1 });
  }
  const parts: string[] = [];
  for (let i = 0; i < out.length; i++) {
    const a = out[i];
    const objs = [a.obj + (a.n > 1 ? ` (${a.n} times)` : "")];
    while (out[i + 1] && out[i + 1].verb === a.verb) {
      const b = out[++i];
      objs.push(b.obj + (b.n > 1 ? ` (${b.n} times)` : ""));
    }
    parts.push(a.verb === "done" ? "done" : `${a.verb} ${objs.filter(Boolean).join(", ")}`);
  }
  return parts.join(", ");
}

export function ledgerReceipt(jsonl: string): string {
  const evs: Ev[] = jsonl.trim().split("\n").map((l) => JSON.parse(l));
  const meta = evs.find((e) => e.task) ?? {};
  const rows: string[] = [];
  const row = (stage: string, act: string, note: string, val: string, cls = "") =>
    rows.push(`<li${cls ? ` class="${cls}"` : ""}><span class="stage">${esc(stage)}</span><span class="k"><span class="act">${esc(act)}</span>${note}</span><b>${val}</b></li>`);

  let start: Ev | null = null, calls: Ev[] = [];
  let first = 0, lastTs = 0;
  const gates = new Map<string, Ev[]>();
  for (const e of evs) {
    if (e.ts) { first ||= e.ts; lastTs = e.ts; }
    if (e.t === "gate") { if (!gates.has(e.label)) gates.set(e.label, []); gates.get(e.label)!.push(e); }
  }
  const gateList = (label: string) =>
    `<span class="gates">${(gates.get(label) ?? []).filter((g) => g.pass).map((g) =>
      `<span>${esc(words(g.gate))}${g.reason && g.reason !== "ok" && !/^changed/.test(g.reason) ? `: ${esc(g.reason)}` : ""}</span>`).join("")}</span>`;

  if (meta.task) row("task", meta.task, `<span class="note">${esc(meta.exercise ?? "")}</span>`, "");
  for (const e of evs) {
    if (e.t === "baseline") {
      row("baseline", "the tests, before any edit", "", `<span class="fail">exit ${esc(String(e.code))}</span>`);
    } else if (e.t === "capsule_start") {
      start = e; calls = [];
    } else if (e.turn && e.name && start) {
      calls.push(e);
    } else if (e.t === "capsule_end" && start) {
      const secs = Math.round((e.ts - start.ts) / 1000);
      let note = "";
      const und = calls.find((c) => c.name === "submit_understanding");
      const plan = calls.find((c) => c.name === "submit_plan");
      if (und) note = `<span class="note">Goal: ${esc(und.args.goal)}</span>`;
      if (plan) {
        const items = plan.args.items ?? [];
        note = `<span class="note">${esc(plural(items.length, "step"))}. Step 1: ${esc(String(items[0]?.text ?? "").slice(0, 120))}…</span>`;
      }
      if (gates.has(e.label)) note += gateList(e.label);
      const act = plan ? "write the steps and their checks" : actions(calls);
      row(e.label, act, note, `${secs} s`);
      start = null;
    } else if (e.t === "tests_green") {
      const skipped = (e.skipped ?? []).length;
      row("tests", `pass after step ${e.after}`, skipped ? `<span class="note">${plural(skipped, "later step")} not needed, so skipped.</span>` : "", `<span class="ok">pass</span>`);
    } else if (e.status) {
      if (gates.has("final")) row("final", "checks on the whole change", gateList("final"), `<span class="ok">pass</span>`);
      const total = Math.round((lastTs - first) / 1000);
      row(e.verified ? "verified" : e.status, `${plural(e.changed?.length ?? 0, "file")} changed, ${plural(e.falseClaims ?? 0, "false claim")}, ${plural(e.asks ?? 0, "question")}`, "", `${total} s`, "tot");
    }
  }
  return `<div class="ledger print" aria-label="A real parmanu run, from its ledger">
<p class="ledger-src"><code>.anu/runs/…/ledger.jsonl</code><span>${esc(meta.model ?? "")}, ${esc(meta.date ?? "")}</span></p>
<ol class="rc">${rows.join("\n")}</ol>
</div>`;
}

/* ---------------- home ---------------- */

export interface DocLink { slug: string; title: string; lead: string; inv?: Inventory; group?: string }

/** The bundle's table of contents: every docs page, grouped, with what each one covers. */
function contents(r: string, docs: DocLink[], version: string): string {
  const groups: [string, DocLink[]][] = [];
  for (const d of docs) {
    const g = d.group ?? "More";
    const last = groups[groups.length - 1];
    if (last && last[0] === g) last[1].push(d); else groups.push([g, [d]]);
  }
  const sum = (k: keyof Inventory) => docs.reduce((n, d) => n + (d.inv?.[k].length ?? 0), 0);
  const total: Inventory = { cmds: Array(sum("cmds")), keys: Array(sum("keys")), envs: Array(sum("envs")) };
  return `<div class="contents" aria-label="Everything in parmanu ${esc(version)}">
  ${groups.map(([g, ds]) => `<div class="ct-grp"><h3>${esc(g)}</h3><ul>${ds.map((d) =>
    `<li><a href="${r}docs/${d.slug}/"><span>${esc(d.title)}</span><small>${esc(d.inv ? tally(d.inv) : "") || "guide"}</small></a></li>`).join("")}</ul></div>`).join("")}
  <p class="ct-sum">${docs.length} pages, ${esc(tally(total))}, counted from the docs when this site was built.</p>
</div>`;
}

/** The latest releases as stubs, newest first, each with its first few additions. */
function shipped(r: string, rels: Release[]): string {
  const done = rels.filter((x) => x.version !== "Unreleased").slice(0, 3);
  if (!done.length) return "";
  return `<section class="leaf">
  <h2>Still shipping.</h2>
  <p class="sub">${rels.filter((x) => x.version !== "Unreleased").length} releases so far, the latest on ${esc(done[0].date)}. Each one is written up from its own commits.</p>
  <div class="stubs">${done.map((x) => {
    const items = [...x.feats.map((f) => ["+", f.text]), ...x.fixes.map((f) => ["fix", f.text])];
    const more = items.length - 3;
    return `<a class="stub" href="${r}changelog/#v${esc(x.version)}"><div class="stub-head"><b>${esc(x.version)}</b><time datetime="${esc(x.date)}">${esc(x.date)}</time></div>` +
      `<ul>${items.slice(0, 3).map(([k, t]) => `<li><span class="${k === "+" ? "add" : "fix"}">${k === "+" ? "added" : "fixed"}</span>${esc(t)}</li>`).join("")}</ul>` +
      `<p>${more > 0 ? `and ${more} more in the changelog` : "read it in the changelog"}</p></a>`;
  }).join("")}</div>
</section>`;
}

export function home(o: { root: string; ledger: string; replay?: string; docs: DocLink[]; repo: string | null; version: string; releases?: Release[] }): string {
  const r = o.root;
  const clone = o.repo ? `git clone ${o.repo} parmanu\ncd parmanu\n` : "";
  return `
<div class="wrap pothi">

<section class="leaf hero">
  <h1>A coding agent for small local models.</h1>
  <p class="pitch">parmanu gets a 9B model to finish real coding tasks. It plans, checks its work after every edit, and asks instead of guessing, on any OpenAI-compatible server such as llama.cpp, LlamaForge or vLLM.</p>
  <div class="cta"><a class="btn primary" href="#install">Install parmanu</a><a class="btn secondary" href="${r}docs/quickstart/">Read the quickstart</a></div>
  <p class="colophon print">On one 16&nbsp;GB card, parmanu and Qwen3.5&nbsp;9B solve <b data-n="41">41 of 45</b> polyglot exercises, where aider solves 8 with the same model, and <b data-n="150">150 of 180</b> it was never tuned on. With the 27B it solves <b data-n="45">45 of 45</b>, the same as Claude Haiku&nbsp;5.5. <a href="${r}benchmarks/polyglot/">Read the benchmark report</a></p>
  <p class="colophon print">On eight changes that real projects merged, Qwen4&nbsp;35B with parmanu's best settings scores 24 and 23 of 24 in two attempts. Claude Haiku&nbsp;5.5 scores 24. <a href="${r}benchmarks/real/">See every task</a></p>
</section>

${o.replay ? `<section class="leaf night">
  <div class="night-text">
    <h2>Watch a 9B model fix a test.</h2>
    <p>A real run, Qwen3.5 9B on one exercise, replayed from its ledger at its own pace.</p>
  </div>
  <div class="hero-run">${o.replay}</div>
</section>` : ""}

<section class="leaf split">
  <div>
    <h2>Every run is written down.</h2>
    <p class="sub">parmanu writes each step to a ledger in <code>.anu/runs/</code>: what the model read, what it changed, which checks ran and what they said. This is a real one, the 27B model on the polyglot bowling exercise.</p>
    <p class="sub">A step only counts when its checks pass: the edit applied, the file parses, the claim matches the diff, and the tests were not touched. A claim the diff does not back up is caught and counted.</p>
  </div>
  ${o.ledger}
</section>

<section class="leaf">
  <h2>Small models need a harness that checks.</h2>
  <p class="sub">A 9B model writes plausible code and then says it is done. parmanu gives it less room to guess.</p>
  <div class="steps">
    <div><h3>It plans first</h3><p>The model writes down the goal and how to tell it is met before it edits anything, then splits the work into steps.</p></div>
    <div><h3>It checks its own work</h3><p>You don't need tests already written. The model sets a check for the task, from your project's tests or one it writes itself, and parmanu runs it after every edit.</p></div>
    <div><h3>It asks instead of guessing</h3><p>When the task is unclear, parmanu asks you. Every answer and assumption goes in the ledger.</p></div>
  </div>
</section>

<section class="leaf split" id="install">
  <div>
    <h2>Install</h2>
    <p class="sub">parmanu ${esc(o.version)} is one program for Windows, macOS and Linux. Point it at a server that is already running a model.</p>
    <p class="sub">Your first run is the <a href="${r}docs/quickstart/">quickstart</a>. Cloud models work too: see <a href="${r}docs/models-and-providers/">models and providers</a>.</p>
  </div>
  <div class="tabs">
    <div role="tablist" aria-label="Install steps">
      <button role="tab" id="t-install" aria-controls="p-install" aria-selected="true">Install</button>
      <button role="tab" id="t-run" aria-controls="p-run" aria-selected="false" tabindex="-1">First run</button>
      <button role="tab" id="t-head" aria-controls="p-head" aria-selected="false" tabindex="-1">Without the chat</button>
      <button role="tab" id="t-src" aria-controls="p-src" aria-selected="false" tabindex="-1">From source</button>
    </div>
    <div role="tabpanel" id="p-install" aria-labelledby="t-install"><div class="code"><pre><code>npm i -g parmanu

<span class="c"># without Node, on macOS or Linux</span>
curl -fsSL https://parmanu.dev/install.sh | sh

<span class="c"># without Node, in PowerShell</span>
irm https://parmanu.dev/install.ps1 | iex</code></pre></div>
      <p>One of the three is enough. <code>anu</code> and <code>parmanu</code> both start it.</p></div>
    <div role="tabpanel" id="p-src" aria-labelledby="t-src" hidden><div class="code"><pre><code>${esc(clone)}bun install
bun run install-cli   <span class="c"># builds dist/anu and copies it to ~/.local/bin</span></code></pre></div>
      <p>${o.repo ? "" : "Run these in a parmanu checkout. "}You need <a href="https://bun.sh">Bun</a> 1.3 or newer. <code>bun link</code> runs it from source instead.</p></div>
    <div role="tabpanel" id="p-run" aria-labelledby="t-run" hidden><div class="code"><pre><code>anu config set model qwen3.5-9b-q8-0
anu config set baseUrl http://localhost:8080/v1
parmanu</code></pre></div>
      <p>If the server needs a key, set <code>ANU_API_KEY</code>. parmanu never prints it.</p></div>
    <div role="tabpanel" id="p-head" aria-labelledby="t-head" hidden><div class="code"><pre><code>anu -p "fix the failing test in src/add.ts"
anu -p --output-format json "..."
anu --mode rpc</code></pre></div>
      <p>One headless run, a JSON result, or a whole session over JSON lines. See <a href="${r}docs/headless/">headless</a>.</p></div>
  </div>
</section>

${shipped(r, o.releases ?? [])}

<section class="leaf">
  <h2>Contents</h2>
  <p class="sub">Sessions you can branch, subagents, MCP, hooks, extensions, packages and skills it learns from its own ledgers. Each entry is a docs page.</p>
  ${contents(r, o.docs, o.version)}
</section>

</div>`;
}

/* ---------------- models ---------------- */

/** The same 9B model under each harness, one session; the same numbers as site/benchmarks.html. parmanu's row is its best configuration. */
const HARNESS_9B = [
  { name: "parmanu", n: 41, us: true },
  { name: "Claude Code", n: 26 },
  { name: "opencode", n: 23 },
  { name: "pi", n: 14 },
  { name: "aider", n: 8 },
];

/** Every model parmanu has been measured with on the polyglot dev split. 9B first: it is the one parmanu is built around. */
const MODELS = [
  { name: "Qwen3.5 9B", role: "the default", n: 41, held: "150/180", build: "Q8_0", cards: 1, id: "qwen3.5-9b-q8-0" },
  { name: "Qwen3.8 27B", role: "the ceiling", n: 45, held: "173/180", build: "IQ4_XS", cards: 1, id: "" },
  { name: "Qwen3.6 35B-A3B", role: "", n: 44, held: "", build: "Q6_K, about 28 GB", cards: 2, id: "" },
  { name: "Gemma 4 31B", role: "", n: 42, held: "", build: "", cards: 1, id: "" },
];

const bar = (n: number, of: number, cls = "") =>
  `<span class="bar${cls ? " " + cls : ""}" style="--w:${((n / of) * 100).toFixed(1)}%"><i></i></span>`;

export function models(root: string): string {
  const h2h = HARNESS_9B.map((h) =>
    `<li${h.us ? ' class="us"' : ""}><span class="k">${esc(h.name)}</span>${bar(h.n, 45)}<b data-n="${h.n}">${h.n}</b></li>`).join("");
  const rows = MODELS.map((m) => `<li${m.n === 41 ? ' class="us"' : ""}>
  <div class="mrow-name"><b>${esc(m.name)}</b>${m.role ? `<span class="role">${esc(m.role)}</span>` : ""}</div>
  <div class="mrow-bar">${bar(m.n, 45)}<span class="ref" aria-hidden="true"></span></div>
  <b class="mrow-n" data-n="${m.n}">${m.n}/45</b>
  <div class="mrow-meta"><span class="cards" title="${m.cards} GPU${m.cards > 1 ? "s" : ""}">${"<i></i>".repeat(m.cards)}${m.cards === 1 ? "one 16 GB card" : "two GPUs"}</span>${m.build ? `<span>${esc(m.build)}</span>` : ""}${m.held ? `<span>held-out ${m.held}</span>` : ""}${m.id ? `<code>${esc(m.id)}</code>` : ""}</div>
</li>`).join("");
  return `<div class="wrap pothi models">
<section class="leaf title">
<h1>Models</h1>
<p class="lede">parmanu is built around a 9B model on one consumer GPU. The harness does the work a bigger model would: it plans, runs the tests itself and refuses an edit its checks do not back up. Unless it says otherwise, every number here is the Aider polyglot dev split, 45 exercises in six languages, graded by the benchmark's own tests.</p>
</section>

<section class="leaf split">
  <div>
    <h2>Same 9B model, five harnesses</h2>
    <p>Qwen3.5 9B Q8_0 on the same server, with the same limits. Only the harness changes. parmanu solves 41, five times what aider gets from the same weights.</p>
    <p class="fine">All five ran in one session, where parmanu scored 35; 41 is its best configuration. Source: <a href="${root}benchmarks/polyglot/">the benchmark report</a>.</p>
  </div>
  <div class="card h2h grow">
    <p class="card-head"><code>qwen3.5-9b-q8-0</code><span>solved of 45, polyglot dev</span></p>
    <ul class="rc">${h2h}</ul>
  </div>
</section>

<section class="leaf">
<h2>Every model parmanu has been measured with</h2>
<p class="sub">The upright line at the end of each bar is 45, the score Claude Haiku 5.5 gets through Claude Code on Anthropic's servers. Qwen3.8 27B reaches it on one card.</p>
<ol class="mrows grow">${rows}</ol>
</section>

<section class="leaf">
<h2>Which one to run</h2>
<p>Start with Qwen3.5 9B: it is the default in the quickstart, it is fast, and it solves 41 of 45 and 150 of the 180 held-out exercises it was never tuned on. When you want every exercise, run Qwen3.8 27B on the same card: 45 of 45, and 173 of 180 held-out.</p>
<p>For changes to a project that already exists, use the 27B or Qwen4 35B-A3B with the <a href="${root}docs/settings/#for-a-27b-to-35b-model-in-an-existing-project">recommended switches</a>. On eight changes that real projects merged they scored 23 and 24 of 24 with their best settings, next to Claude Haiku's 24; with the default settings they scored 16 and 15. See <a href="${root}benchmarks/real/">every task</a>.</p>
<h3>Point parmanu at it</h3>
<div class="code"><pre><code>anu config set model qwen3.5-9b-q8-0
anu config set baseUrl http://localhost:8080/v1</code></pre></div>
<p>Any OpenAI-compatible server works: llama.cpp, LlamaForge or vLLM. <code>/model</code> or <kbd class="keys"><kbd>Ctrl</kbd>+<kbd>L</kbd></kbd> switches in the chat, and switching between local models unloads the old one first. Hosted providers work too; see <a href="${root}docs/models-and-providers/">models and providers</a> and <a href="${root}docs/cloud/">Bedrock and Azure</a>.</p>
</section>
</div>`;
}

/* ---------------- changelog ---------------- */

/** `version` is set on a commit that changed package.json's version to that value. */
export interface Commit { hash: string; date: string; subject: string; version?: string }
export interface Release { version: string; date: string; feats: { scope: string; text: string }[]; fixes: { scope: string; text: string }[] }

/**
 * Newest first. A release starts at the commit that set its version in package.json, and takes that commit and the
 * feat and fix commits before it, back to the previous release. Without version data, `release: X` subjects mark them.
 */
/** Sentence case, except a first word that is a name or a command: parmanu, bun, --flag, /login, todo_write. */
export function sentence(s: string): string {
  const first = s.split(/\s/)[0];
  if (/^(anu\b|parmanu|bun|npm|git|aider|opencode|pi|llama)/.test(first) || /[^A-Za-z']/.test(first)) return s;
  return s[0].toUpperCase() + s.slice(1);
}

export function releases(commits: Commit[]): Release[] {
  const out: Release[] = [];
  const byVersion = commits.some((c) => c.version);
  let cur: Release = { version: "Unreleased", date: "", feats: [], fixes: [] };
  const flush = () => { if (cur.feats.length || cur.fixes.length || cur.version !== "Unreleased") out.push(cur); };
  for (const c of commits) {
    const rel = byVersion ? c.version : c.subject.match(/^release:\s*(\S+)/)?.[1];
    if (rel) { flush(); cur = { version: rel, date: c.date, feats: [], fixes: [] }; }
    const m = c.subject.match(/^(feat|fix)(?:\(([^)]+)\))?!?:\s*(.+?)(?:\s*\(\d+\.\d+\.\d+\))?$/);
    if (!m) continue;
    const entry = { scope: m[2] ?? "", text: sentence(m[3]) };
    (m[1] === "feat" ? cur.feats : cur.fixes).push(entry);
  }
  flush();
  return out.filter((r) => r.feats.length || r.fixes.length);
}

export function changelog(rels: Release[]): string {
  const list = (title: string, xs: Release["feats"]) => xs.length
    ? `<h3>${title}</h3><ul>${xs.map((x) => `<li>${x.scope ? `<span class="scope">${esc(x.scope)}</span>` : ""}${esc(x.text)}</li>`).join("")}</ul>` : "";
  return `<div class="wrap pothi">
<section class="leaf title">
<h1>Changelog</h1>
<p class="lede">What each release added, written from the commits that went into it.</p>
</section>
${rels.map((r) => `<section class="leaf release" id="v${esc(r.version)}"><div><h2>${esc(r.version)}</h2>${r.date ? `<time datetime="${r.date}">${r.date}</time>` : ""}</div>
<div>${list("Added", r.feats)}${list("Fixed", r.fixes)}</div></section>`).join("\n")}
</div>`;
}

/** sitemap.xml for the given paths ("" is home, "docs/cli/" a page), sorted, under the site's origin. */
export function sitemap(paths: string[], origin = "https://parmanu.dev"): string {
  const urls = [...new Set(paths)].sort().map((p) => `<url><loc>${origin}/${p.replace(/&/g, "&amp;")}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}
