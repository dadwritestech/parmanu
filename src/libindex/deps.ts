import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A dependency the repository declares. `version` is what the manifest says (exact, a range, or absent). */
export interface Dep {
  lang: 'java' | 'rust' | 'javascript' | 'python' | 'go';
  /** Maven `group:artifact`, crate, npm package, PyPI distribution, Go module path. */
  name: string;
  version?: string;
}

/** How a dependency is remembered (declined, offered): `java:com.google.guava:guava`. */
export const depKey = (d: Dep) => `${d.lang}:${d.name}`;

const read = (root: string, f: string) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : '');

export function declaredDeps(root: string): Dep[] {
  const deps: Dep[] = [];
  // Gradle: implementation 'g:a:v', api("g:a:v"), testImplementation 'g:a', testImplementation group: 'g', name: 'a', version: 'v'.
  for (const f of ['build.gradle', 'build.gradle.kts']) {
    const s = read(root, f);
    // The version may be left to a BOM (`testImplementation "org.junit.jupiter:junit-jupiter"`).
    for (const m of s.matchAll(/^\s*\w+\s*\(?\s*["']([\w.-]+):([\w.-]+)(?::([\w.+-]+))?["']/gm))
      deps.push({ lang: 'java', name: `${m[1]}:${m[2]}`, ...(m[3] ? { version: m[3] } : {}) });
    for (const m of s.matchAll(/group\s*:\s*["']([\w.-]+)["']\s*,\s*name\s*:\s*["']([\w.-]+)["']\s*,\s*version\s*:\s*["']([\w.+-]+)["']/g))
      deps.push({ lang: 'java', name: `${m[1]}:${m[2]}`, version: m[3] });
  }
  const pom = read(root, 'pom.xml');
  for (const m of pom.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const tag = (t: string) => m[1].match(new RegExp(`<${t}>\\s*([^<\\s]+)\\s*</${t}>`))?.[1];
    const g = tag('groupId');
    const a = tag('artifactId');
    const v = tag('version');
    if (g && a) deps.push({ lang: 'java', name: `${g}:${a}`, ...(v && !v.includes('$') ? { version: v } : {}) });
  }
  // Cargo: name = "1.2", name = { version = "1.2", ... } under any *dependencies table.
  let inDeps = false;
  for (const line of read(root, 'Cargo.toml').split(/\r?\n/)) {
    const h = line.match(/^\s*\[([^\]]+)\]/);
    if (h) {
      inDeps = /(^|\.)(dev-|build-)?dependencies$/.test(h[1].trim());
      continue;
    }
    if (!inDeps) continue;
    const m = line.match(/^\s*([\w-]+)\s*=\s*(?:"([^"]+)"|\{.*?version\s*=\s*"([^"]+)")?/);
    if (m) deps.push({ lang: 'rust', name: m[1], ...(m[2] || m[3] ? { version: m[2] || m[3] } : {}) });
  }
  const pkg = read(root, 'package.json');
  if (pkg) {
    try {
      const j = JSON.parse(pkg) as Record<string, Record<string, string> | undefined>;
      for (const k of ['dependencies', 'devDependencies', 'peerDependencies'])
        for (const [name, version] of Object.entries(j[k] ?? {})) deps.push({ lang: 'javascript', name, version });
    } catch {
      // A broken package.json declares nothing usable.
    }
  }
  for (const line of read(root, 'requirements.txt').split(/\r?\n/)) {
    const m = line.replace(/#.*/, '').trim().match(/^([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*(?:==\s*([\w.+-]+)|[<>=!~].*)?$/);
    if (m) deps.push({ lang: 'python', name: m[1], ...(m[2] ? { version: m[2] } : {}) });
  }
  const pyproject = read(root, 'pyproject.toml');
  // The list ends at the first `]` outside a quoted string (`"click[extra]>=8"` has one inside).
  const list = pyproject.match(/^\s*dependencies\s*=\s*\[((?:[^\]"']|"[^"]*"|'[^']*')*)\]/m)?.[1] ?? '';
  for (const m of list.matchAll(/["']([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*(?:==\s*([\w.+-]+))?[^"']*["']/g))
    deps.push({ lang: 'python', name: m[1], ...(m[2] ? { version: m[2] } : {}) });
  // go.mod: require x v1 and require ( x v1 \n y v2 ).
  const gomod = read(root, 'go.mod');
  for (const m of gomod.matchAll(/^\s*(?:require\s+)?([\w.~-]+\.[\w.~/-]+)\s+(v[\w.+-]+)/gm)) deps.push({ lang: 'go', name: m[1], version: m[2] });
  const seen = new Set<string>();
  return deps.filter((d) => !seen.has(`${d.lang}:${d.name}`) && seen.add(`${d.lang}:${d.name}`));
}

const NOISE = new Set(['com', 'org', 'io', 'net', 'github', 'gitlab', 'golang', 'www', 'java', 'javax', 'lib', 'core', 'api', 'std', 'the', 'js', 'py', 'rs']);
const words = (s: string) => s.toLowerCase().split(/[.:/@_-]+/).filter((w) => w.length >= 3 && !NOISE.has(w));

/** The declared dependency a query is probably about (`com.google.common.collect.X` ↔ `com.google.guava:guava`). */
export function depForQuery(deps: Dep[], query: string, lang?: string): Dep | null {
  const q = new Set(words(query));
  let best: { d: Dep; n: number } | null = null;
  for (const d of deps) {
    if (lang && d.lang !== lang) continue;
    const n = words(d.name).filter((w) => q.has(w)).length;
    if (n && (!best || n > best.n)) best = { d, n };
  }
  return best?.d ?? null;
}
