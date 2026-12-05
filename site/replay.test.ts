import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { replay } from "./replay.ts";

const html = replay(readFileSync(new URL("./session-9b.jsonl", import.meta.url), "utf8"));

test("the home replay draws the real 9B run, finished, with timings", () => {
  expect(html).toContain('<figure class="replay"');
  expect(html).toContain("qwen3.5-9b-q8-0");
  expect(html).toContain("anu-test go");
  expect(html).toContain('<span class="v">verified</span>');
  expect(html.match(/data-t="/g)!.length).toBeGreaterThan(8);
});

test("the replay leaks no machine paths and claims nothing the ledger lacks", () => {
  expect(html).not.toMatch(/[A-Z]:[\\/]/);
  expect(html).not.toContain("false claims");
});
