import { describe, expect, test } from "bun:test";
import { inline, keycaps, md, slug } from "./md.ts";
import { inventory, pageReceipt, tally } from "./docmeta.ts";

describe("site markdown", () => {
  test("headings get GitHub ids and the first h1 is the title", () => {
    const d = md("# Quickstart\n\n## Skills and prompt templates\n\n## Keys\n\n## Keys\n");
    expect(d.title).toBe("Quickstart");
    expect(d.headings.map((h) => h.id)).toEqual(["skills-and-prompt-templates", "keys", "keys-1"]);
    expect(slug("Headless, JSON, RPC and the SDK")).toBe("headless-json-rpc-and-the-sdk");
  });

  test("placeholders and raw HTML are escaped, code spans are kept literal", () => {
    expect(inline("`/name <name>` and <b>")).toBe('<code class="cmd">/name &lt;name&gt;</code> and &lt;b&gt;');
    expect(inline("`a **b**`")).toBe("<code>a **b**</code>");
  });

  test("links go through the link function; null drops the link", () => {
    const link = (h: string) => (h.endsWith(".md") ? "/docs/" + h.replace(".md", "/") : null);
    expect(inline("see [hooks](hooks.md) and [x](examples/x)", link)).toBe('see <a href="/docs/hooks/">hooks</a> and x');
  });

  test("tight nested lists with wrapped lines", () => {
    const d = md("- one\n  wrapped\n  - inner\n- two\n");
    expect(d.html).toBe("<ul><li>one wrapped\n<ul><li>inner</li></ul></li><li>two</li></ul>");
  });

  test("ordered lists and fences", () => {
    expect(md("1. a\n2. b\n").html).toBe("<ol><li>a</li><li>b</li></ol>");
    expect(md("```\nparmanu   # the chat\n```\n").html).toBe(
      '<div class="code term"><span class="code-lang">shell</span><pre><code class="lang-shell">' +
      '<span class="ln">parmanu  <span class="c"> # the chat</span></span></code></pre></div>');
  });

  test("tables split on pipes outside code spans", () => {
    const d = md("| Key | What |\n|---|---|\n| `a|b` | c |\n");
    expect(d.html).toContain("<td><code>a|b</code></td><td>c</td>");
  });

  test("lead is the first top-level paragraph", () => {
    expect(md("# T\n\nFirst `x` line\ncontinues.\n\nSecond.").lead).toBe("First x line continues.");
  });

  test("bold key combos become keycaps; other bold stays bold", () => {
    expect(inline("press **Ctrl+C** to stop")).toBe('press <kbd class="keys"><kbd>Ctrl</kbd>+<kbd>C</kbd></kbd> to stop');
    expect(inline("**Esc**")).toBe('<kbd class="keys"><kbd>Esc</kbd></kbd>');
    expect(inline("**Note**")).toBe("<strong>Note</strong>");
  });

  test("a Key column shows every combo as keycaps, but not inside code", () => {
    expect(keycaps("Shift+Up / Shift+Down, <code>Ctrl+C</code>")).toBe(
      '<kbd class="keys"><kbd>Shift</kbd>+<kbd>Up</kbd></kbd> / <kbd class="keys"><kbd>Shift</kbd>+<kbd>Down</kbd></kbd>, <code>Ctrl+C</code>');
    expect(md("| Key | What |\n|---|---|\n| Enter | send |\n").html).toContain('<td><kbd class="keys"><kbd>Enter</kbd></kbd></td>');
  });

  test("environment variables are marked", () => {
    expect(inline("`ANU_MODEL`")).toBe('<code class="env">ANU_MODEL</code>');
  });

  test("shell and json fences are told apart", () => {
    expect(md('```json\n{"a": true}\n```\n').html).toContain('<span class="k">&quot;a&quot;</span>: <span class="n">true</span>');
    expect(md("```ts\nconst a = 1\n```\n").html).toContain('<code class="lang-ts">const a = 1</code>');
  });

  test("the page receipt lists commands, keys and variables, linked to where each first appears", () => {
    const d = md("# T\n\nLead.\n\n## Chat\n\nUse `/model x`, **Ctrl+C** and `ANU_MODEL`.\n\n| Command | What |\n|---|---|\n| `/model` | again |\n| `/clear` | wipe |\n");
    const inv = inventory(d.html);
    expect(inv.cmds).toEqual([{ label: "/model", href: "#chat" }, { label: "/clear", href: "#cmd-clear" }]);
    expect(inv.keys).toEqual([{ label: "Ctrl+C", href: "#chat" }]);
    expect(inv.envs).toEqual([{ label: "ANU_MODEL", href: "#chat" }]);
    expect(tally(inv)).toBe("2 commands, 1 key, 1 variable");
    expect(pageReceipt(inv, "docs/t.md", "0.4.17")).toContain('<a href="#cmd-clear"><code class="cmd">/clear</code></a>');
    expect(pageReceipt({ cmds: [], keys: [], envs: [] }, "x", "y")).toBe("");
  });
});
