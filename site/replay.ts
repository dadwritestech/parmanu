// A real parmanu run, drawn as the terminal it ran in. The page renders the finished run, so it reads the same
// without JavaScript or with reduced motion; site.js rewinds it and plays it back at the run's own pace.
import { esc } from "./md.ts";

interface Ev { [k: string]: any }

const fmt = (n: number) => n.toLocaleString("en-US");

export function replay(jsonl: string): string {
  const evs: Ev[] = jsonl.trim().split("\n").map((l) => JSON.parse(l));
  const meta = evs.find((e) => e.task) ?? {};
  const t0: number = meta.start ?? evs.find((e) => e.ts)?.ts ?? 0;
  let turn = 0, ctx = 0, last = 0;
  const lines: string[] = [];
  const line = (ts: number | undefined, verb: string, what: string, cls = "", note = "") => {
    const t = ts ? Math.max(0, Math.round((ts - t0) / 100) / 10) : last;
    last = t;
    lines.push(`<li${cls ? ` class="${cls}"` : ""} data-t="${t}" data-turn="${turn}" data-ctx="${ctx}">` +
      `<span class="v">${esc(verb)}</span><span class="w">${what}</span>${note ? `<span class="n">${note}</span>` : ""}<span class="r">${Math.round(t)} s</span></li>`);
  };

  for (const e of evs) {
    if (e.t === "llm") { turn = e.turn; ctx = e.prompt + e.completion; continue; }
    if (e.t === "tool") {
      const a = e.args ?? {};
      if (e.name === "bash") line(e.ts, "run", esc(a.cmd ?? ""), "", e.exit != null ? `exit ${esc(String(e.exit))}` : "");
      else if (e.name === "set_check") line(e.ts, "check", esc(a.what ?? ""), "", "kept");
      else line(e.ts, e.name, esc(a.path ?? a.cmd ?? ""));
    } else if (e.t === "check") {
      line(e.ts, "parmanu", "runs the tests itself", e.code === 0 ? "ok" : "bad", e.code === 0 ? "pass" : `exit ${e.code}`);
    } else if (e.t === "green") {
      line(e.ts, "parmanu", `tests green after turn ${e.turn}`, "ok");
    } else if (e.t === "project_check") {
      line(e.ts, "parmanu", "checks the whole change", e.code === 0 ? "ok" : "bad", e.code === 0 ? "pass" : `exit ${e.code}`);
    } else if (e.t === "end") {
      const st = evs.find((x) => x.status) ?? {};
      const n = (st.changed ?? []).length;
      line(e.ts, e.verified ? "verified" : "done", `${n} file${n === 1 ? "" : "s"} changed${st.falseClaims != null ? `, ${st.falseClaims} false claims` : ""}`, "end");
    }
  }

  const where = String(meta.exercise ?? "").split("/").pop() ?? "";
  return `<figure class="replay" aria-label="A real parmanu run with ${esc(meta.model ?? "")}, from its ledger">
<div class="rp-bar"><span class="rp-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>~/${esc(where)}</span><span>${esc(meta.date ?? "")}</span></div>
<ol class="rp-lines">
<li class="rp-cmd" data-t="0"><span class="ps" aria-hidden="true">$</span><span class="typed">anu -p "${esc(meta.task ?? "")}"</span></li>
${lines.join("\n")}
</ol>
<div class="rp-foot"><span>${esc(meta.model ?? "")}</span><span>turn <b data-k="turn">${turn}</b></span><span><b data-k="ctx">${fmt(ctx)}</b> tokens</span><span><b data-k="t">${Math.round(last)}</b> s</span><span>$0.00</span></div>
<div class="rp-slot" aria-hidden="true"></div>
</figure>`;
}
