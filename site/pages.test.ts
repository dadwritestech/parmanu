import { expect, test } from "bun:test";
import { releases, sentence, sitemap, type Commit } from "./pages.ts";

test("a version bump inside a feat commit starts a release and keeps that feat", () => {
  const commits: Commit[] = [
    { hash: "e", date: "2026-12-03", subject: "feat(ide): lock files" },
    { hash: "d", date: "2026-12-02", subject: "feat(auth): anu login (0.4.16)", version: "0.4.16" },
    { hash: "c", date: "2026-12-02", subject: "fix(host): timeout" },
    { hash: "b", date: "2026-12-01", subject: "docs: remote", version: "0.4.15" },
    { hash: "a", date: "2026-12-01", subject: "feat(remote): serve" },
  ];
  const r = releases(commits);
  expect(r.map((x) => x.version)).toEqual(["Unreleased", "0.4.16", "0.4.15"]);
  expect(r[1].feats).toEqual([{ scope: "auth", text: "anu login" }]);
  expect(r[1].fixes).toEqual([{ scope: "host", text: "Timeout" }]);
  expect(r[2].feats).toEqual([{ scope: "remote", text: "Serve" }]);
});

test("without version data, release: subjects mark the releases", () => {
  const r = releases([
    { hash: "b", date: "2026-11-30", subject: "release: 0.4.13" },
    { hash: "a", date: "2026-11-30", subject: "feat(lsp): servers" },
  ]);
  expect(r.map((x) => x.version)).toEqual(["0.4.13"]);
});

test("sentence case leaves names and commands as written", () => {
  expect(sentence("anu login and logout")).toBe("anu login and logout");
  expect(sentence("--host over ssh")).toBe("--host over ssh");
  expect(sentence("todo_write keeps a list")).toBe("todo_write keeps a list");
  expect(sentence("background sessions")).toBe("Background sessions");
});

test("the sitemap lists each page once, sorted, under the origin", () => {
  const x = sitemap(["docs/cli/", "", "docs/cli/", "models/"]);
  expect(x.match(/<loc>[^<]+<\/loc>/g)).toEqual([
    "<loc>https://parmanu.dev/</loc>", "<loc>https://parmanu.dev/docs/cli/</loc>", "<loc>https://parmanu.dev/models/</loc>",
  ]);
  expect(x.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
});
