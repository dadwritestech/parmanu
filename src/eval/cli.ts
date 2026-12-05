import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { CliIO } from '../cli';
import { resolveApiKey } from '../llm/key';
import { CONFIGS, type Config } from './configs';
import { DEFAULT_IMAGE } from './prepare';
import { buildReport } from './report';
import { readResults } from './results';
import { defaultDeps, type PolyglotDeps, runPolyglot } from './run';
import type { Split } from './split';

export const EVAL_USAGE = `  anu eval polyglot --bench <dir> --config <parmanu|parmanu-loose|aider|opencode|pi|claude-code> --model <id>
      [--split dev|heldout|all] [--only <id-or-lang,...>] [--limit <n>] [--wall-min <n>] [--grace-min <n>]
      [--work <dir>] [--results <file>] [--image <tag>] [--base-url <url>]
  anu eval report [--results <file>] [--out <file>]`;

const SPLITS = ['dev', 'heldout', 'all'];

export async function evalMain(argv: string[], io: CliIO, deps: PolyglotDeps = defaultDeps): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        bench: { type: 'string' },
        config: { type: 'string' },
        model: { type: 'string' },
        split: { type: 'string' },
        only: { type: 'string' },
        limit: { type: 'string' },
        'wall-min': { type: 'string' },
        'grace-min': { type: 'string' },
        work: { type: 'string' },
        results: { type: 'string' },
        image: { type: 'string' },
        'base-url': { type: 'string' },
        out: { type: 'string' },
      },
    });
  } catch (e) {
    io.err(`${(e as Error).message}\n${EVAL_USAGE}`);
    return 1;
  }
  const v = parsed.values;
  const [sub] = parsed.positionals;
  const root = resolve(io.cwd);
  const results = resolve(root, v.results ?? 'eval-results/polyglot.jsonl');

  if (sub === 'report') {
    const md = buildReport(readResults(results));
    if (v.out) {
      const p = resolve(root, v.out);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, md);
      io.err(`wrote ${p}`);
    } else io.out(md);
    return 0;
  }
  if (sub !== 'polyglot') {
    io.err(`unknown eval command: ${sub ?? '(none)'}\n${EVAL_USAGE}`);
    return 1;
  }

  const config = v.config as Config;
  if (!CONFIGS.includes(config)) {
    io.err(`--config must be one of ${CONFIGS.join(', ')}`);
    return 1;
  }
  if (!v.bench || !existsSync(resolve(root, v.bench))) {
    io.err('--bench must point at a checkout of Aider-AI/polyglot-benchmark');
    return 1;
  }
  const model = v.model ?? io.env.ANU_MODEL;
  if (!model) {
    io.err('no model: pass --model <id> or set ANU_MODEL');
    return 1;
  }
  const split = v.split ?? 'dev';
  if (!SPLITS.includes(split)) {
    io.err('--split must be dev, heldout or all');
    return 1;
  }
  const wallMin = Number(v['wall-min'] ?? 10);
  const graceMin = Number(v['grace-min'] ?? 0);
  if (!(graceMin >= 0)) {
    io.err('--grace-min must be a number >= 0');
    return 1;
  }
  const limit = v.limit === undefined ? undefined : Number(v.limit);
  if (!(wallMin > 0) || (limit !== undefined && !(limit >= 0))) {
    io.err('--wall-min must be a positive number and --limit a number >= 0');
    return 1;
  }

  const res = await runPolyglot(
    {
      bench: resolve(root, v.bench),
      config,
      model,
      baseUrl: v['base-url'] ?? io.env.ANU_BASE_URL ?? 'http://localhost:8080/v1',
      apiKey: resolveApiKey(io.env),
      split: split as Split | 'all',
      only: v.only ? v.only.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
      limit,
      work: resolve(root, v.work ?? 'eval-work'),
      results,
      image: v.image ?? DEFAULT_IMAGE,
      wallMin,
      graceMin,
      env: io.env,
      log: (line) => io.err(line),
    },
    deps,
  );
  io.out(`${config} ${model}: ${res.filter((r) => r.passed).length}/${res.length} solved this run; results in ${results}`);
  return 0;
}
