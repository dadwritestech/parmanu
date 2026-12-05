// parmanu site: theme toggle, copy buttons, search, contents highlight, menus, tabs and the ledger print.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const root = document.documentElement;

  // Theme: the system decides until the toggle is used.
  const dark = () => root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  $(".theme-btn")?.addEventListener("click", () => {
    const next = dark() ? "light" : "dark";
    root.dataset.theme = next;
    try { localStorage.setItem("parmanu-theme", next); } catch {}
  });


  // Copy buttons on code blocks.
  for (const box of $$(".code")) {
    const b = document.createElement("button");
    b.className = "copy"; b.type = "button"; b.textContent = "Copy";
    b.addEventListener("click", async () => {
      const text = $("code", box).innerText.replace(/\n$/, "");
      try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { b.textContent = "Press Ctrl+C"; }
      b.classList.add("done");
      setTimeout(() => { b.textContent = "Copy"; b.classList.remove("done"); }, 1600);
    });
    box.append(b);
  }

  // Menus on small screens.
  $(".menu-btn")?.addEventListener("click", (e) => {
    const open = $(".top").classList.toggle("open");
    e.currentTarget.setAttribute("aria-expanded", String(open));
  });
  $(".side-toggle")?.addEventListener("click", (e) => {
    const open = $(".side").classList.toggle("open");
    e.currentTarget.setAttribute("aria-expanded", String(open));
  });

  // Tabs.
  for (const tabs of $$(".tabs")) {
    const btns = $$("[role=tab]", tabs);
    const pick = (b) => {
      for (const x of btns) {
        const on = x === b;
        x.setAttribute("aria-selected", String(on));
        x.tabIndex = on ? 0 : -1;
        $("#" + x.getAttribute("aria-controls")).hidden = !on;
      }
    };
    btns.forEach((b, i) => {
      b.addEventListener("click", () => pick(b));
      b.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (d) { const n = btns[(i + d + btns.length) % btns.length]; pick(n); n.focus(); }
      });
    });
  }

  // On this page: mark the section being read.
  const toc = $$(".toc a");
  if (toc.length && "IntersectionObserver" in window) {
    const map = new Map(toc.map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
    const seen = new Set();
    const io = new IntersectionObserver((es) => {
      for (const e of es) e.isIntersecting ? seen.add(e.target.id) : seen.delete(e.target.id);
      const first = [...map.keys()].find((id) => seen.has(id));
      if (first) for (const [id, a] of map) a.classList.toggle("on", id === first);
    }, { rootMargin: "-80px 0px -60% 0px" });
    for (const id of map.keys()) { const h = document.getElementById(id); if (h) io.observe(h); }
  }

  // Motion. Everything is drawn finished; this only rewinds it and plays it back, once, when it comes into view.
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window);
  const inView = (el, fn, threshold = 0.25) => {
    if (still) return fn();
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); fn(); } }, { threshold });
    io.observe(el);
  };
  const tween = (from, to, ms, set) => {
    if (still) return set(to);
    const t0 = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - p, 3);
      set(from + (to - from) * e);
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  // Numbers such as 41/45 count up from zero; the text after the number stays put.
  const countUp = (box) => $$("[data-n]", box).forEach((b, i) => {
    const text = b.textContent, n = Number(b.dataset.n);
    b.textContent = text.replace(/^\d+/, "0");
    setTimeout(() => tween(0, n, 900, (v) => { b.textContent = text.replace(/^\d+/, String(Math.round(v))); }), i * 140);
  });
  // Cards print line by line; bars grow.
  const print = (el) => { el.classList.add("go"); countUp(el); };
  for (const el of $$(".print")) {
    $$(".rc li", el).forEach((li, i) => li.style.setProperty("--i", i));
    if (!el.closest(".hero-run")) inView(el, () => print(el));
  }
  for (const el of $$(".grow")) {
    $$(":scope > li, .rc > li", el).forEach((li, i) => li.style.setProperty("--i", i));
    inView(el, () => print(el), 0.3);
  }

  // The hero run: types the command, then shows each ledger line after the gap it really took, sped up.
  const rp = $(".replay");
  if (rp) {
    const receipt = $(".hero-run .print");
    const lines = $$(".rp-lines li", rp), cmd = lines[0], typed = $(".typed", cmd), full = typed.textContent;
    const foot = { turn: $("[data-k=turn]", rp), ctx: $("[data-k=ctx]", rp), t: $("[data-k=t]", rp) };
    const fmt = { turn: (v) => String(Math.round(v)), ctx: (v) => Math.round(v).toLocaleString("en-US"), t: (v) => String(Math.round(v)) };
    const now = { turn: 0, ctx: 0, t: 0 };
    const show = (k, v, ms) => { const from = now[k]; now[k] = v; tween(from, v, ms, (x) => { foot[k].textContent = fmt[k](x); }); };
    let timers = [];
    const later = (fn, ms) => timers.push(setTimeout(fn, ms));
    const again = document.createElement("button");
    again.type = "button"; again.className = "rp-again"; again.textContent = "Replay"; again.hidden = true;
    $(".rp-bar", rp).append(again);

    const play = () => {
      timers.forEach(clearTimeout); timers = [];
      again.hidden = true;
      rp.classList.remove("played"); rp.classList.add("playing");
      lines.forEach((l) => l.classList.remove("on", "done"));
      for (const k in now) { now[k] = 0; foot[k].textContent = "0"; }
      typed.textContent = "";
      cmd.classList.add("on");
      let i = 0;
      const type = () => {
        typed.textContent = full.slice(0, ++i);
        if (i < full.length) later(type, 22 + Math.random() * 38);
        else { cmd.classList.add("done"); later(() => step(1), 500); }
      };
      const step = (k) => {
        if (k >= lines.length) {
          rp.classList.replace("playing", "played");
          again.hidden = false;
          if (receipt && !receipt.classList.contains("go")) later(() => print(receipt), 250);
          return;
        }
        const li = lines[k], d = li.dataset, gap = Number(lines[k + 1]?.dataset.t ?? d.t) - Number(d.t);
        li.classList.add("on");
        const ms = Math.min(1300, Math.max(320, 260 + gap * 70));
        show("turn", Number(d.turn), 250); show("ctx", Number(d.ctx), ms); show("t", Number(d.t), ms);
        later(() => step(k + 1), ms);
      };
      later(type, 500);
    };
    again.addEventListener("click", play);
    // A tab opened in the background waits until it is looked at.
    const start = () => document.hidden
      ? document.addEventListener("visibilitychange", function v() { if (!document.hidden) { document.removeEventListener("visibilitychange", v); play(); } })
      : play();
    if (still) { if (receipt) print(receipt); } else inView(rp, start, 0.4);
  }

  // Search over every docs heading.
  const dlg = $(".search"), input = $(".search input"), list = $(".search ul");
  let index = null, sel = 0;
  const load = async () => index ??= await fetch(document.body.dataset.root + "search.json").then((r) => r.json());
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const render = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = !words.length ? [] : index
      .map((d) => {
        const hay = (d.p + " " + d.h + " " + d.x).toLowerCase();
        if (!words.every((w) => hay.includes(w))) return null;
        const score = words.reduce((s, w) => s + (d.h.toLowerCase().includes(w) ? 3 : 0) + (d.p.toLowerCase().includes(w) ? 1 : 0), 0);
        return { d, score };
      })
      .filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 12);
    sel = 0;
    list.innerHTML = hits.length
      ? hits.map(({ d }, i) => `<li><a href="${esc(document.body.dataset.root + d.u)}"${i ? "" : ' class="sel"'}>${esc(d.h)}<small>${esc(d.p)}${d.x ? ": " + esc(d.x) : ""}</small></a></li>`).join("")
      : words.length ? '<li><p class="empty">No docs heading matches that. Try a command, such as /tree, or a word, such as hooks.</p></li>' : "";
  };
  const open = async () => { dlg.hidden = false; input.value = ""; list.innerHTML = ""; input.focus(); await load(); };
  const close = () => { dlg.hidden = true; };
  $(".search-open")?.addEventListener("click", open);
  dlg?.addEventListener("click", (e) => { if (e.target === dlg) close(); });
  input?.addEventListener("input", async () => { await load(); render(); });
  input?.addEventListener("keydown", (e) => {
    const links = $$("a", list);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!links.length) return;
      sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + links.length) % links.length;
      links.forEach((a, i) => a.classList.toggle("sel", i === sel));
      links[sel].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && links[sel]) location.href = links[sel].href;
  });
  addEventListener("keydown", (e) => {
    const typing = /input|textarea/i.test(document.activeElement?.tagName ?? "");
    if ((e.key === "/" && !typing) || (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); open(); }
    else if (e.key === "Escape" && dlg && !dlg.hidden) close();
  });
})();
