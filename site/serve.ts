#!/usr/bin/env bun
// Serves site/dist on http://localhost:4321 (PORT overrides) for checking a build. Not for production.
import { existsSync, statSync } from "node:fs";
import { join, normalize } from "node:path";

const dist = join(import.meta.dir, "dist");
const port = Number(process.env.PORT ?? 4321);

Bun.serve({
  port,
  hostname: "127.0.0.1",
  fetch(req) {
    const path = decodeURIComponent(new URL(req.url).pathname);
    let file = normalize(join(dist, path));
    if (!file.startsWith(dist)) return new Response("Not found", { status: 404 });
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (existsSync(file)) return new Response(Bun.file(file));
    return new Response(Bun.file(join(dist, "404.html")), { status: 404, headers: { "content-type": "text/html" } });
  },
});
console.log(`site: http://localhost:${port}/`);
