import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanPlan, makePlan } from '../agent/planner';
import type { Ledger } from '../ledger/ledger';
import type { LLM } from '../llm/types';
import { costOf, formatCost } from '../models/cost';
import { listLocal, unloadLocal } from '../models/local';
import { makeClient, profileForModel } from '../models/make';
import { keyFor, loadRegistry, resolveModel } from '../models/registry';
import type { Env } from './deps';

export interface PlanSetup {
  root: string;
  task: string;
  env: Env;
  /** The builder's model and server: a planner on the same server takes its place in memory for a while. */
  model: string;
  baseUrl: string;
  runDir: string;
  ledger: Ledger;
  err(s: string): void;
  /** Tests put a scripted planner and server here. */
  llm?: LLM;
  fetchFn?: typeof fetch;
}

const planPath = (runDir: string) => join(runDir, 'plan.md');

/** The plan a run was started with, for resuming it. */
export const savedPlan = (runDir: string): string | undefined => (existsSync(planPath(runDir)) ? readFileSync(planPath(runDir), 'utf8') : undefined);

function save(s: PlanSetup, plan: string): string {
  mkdirSync(s.runDir, { recursive: true });
  writeFileSync(planPath(s.runDir), plan);
  return plan;
}

/**
 * ANU_PLAN_FILE: a plan written beforehand. ANU_PLANNER: the model that writes one now, a local id or provider/id.
 * Runs before anything touches the builder's model, since both may not fit in memory together. A planner that fails
 * costs the run its plan, never the run; a plan file that cannot be read is the user's mistake and stops it.
 */
export async function planTask(s: PlanSetup): Promise<string | undefined> {
  const { env, ledger } = s;
  if (env.ANU_PLAN_FILE) {
    const p = resolve(s.root, env.ANU_PLAN_FILE);
    if (!existsSync(p)) throw new Error(`no such plan file: ${p}`);
    const plan = cleanPlan(readFileSync(p, 'utf8'));
    if (!plan) throw new Error(`the plan file is empty or too short to be a plan: ${p}`);
    ledger.append('planned', { from: 'file', chars: plan.length });
    return save(s, plan);
  }
  if (!env.ANU_PLANNER) return undefined;
  const t0 = Date.now();
  const reg = loadRegistry({ ...env, ANU_BASE_URL: s.baseUrl }, s.root);
  const m = resolveModel(reg, env.ANU_PLANNER);
  const key = keyFor(env, reg, m.providerName);
  const swap = m.providerName === 'local' && m.model.id !== s.model && env.ANU_KEEP_LOADED !== '1';
  const unload = async (id: string) => {
    try {
      const up = (await listLocal(s.baseUrl, key, s.fetchFn)).some((x) => x.id === id && x.loaded);
      if (up) await unloadLocal(s.baseUrl, key, id, s.fetchFn);
    } catch (e) {
      s.err(`  (could not unload ${id}: ${(e as Error).message})`);
    }
  };
  s.err(`  planning with ${env.ANU_PLANNER}`);
  if (swap) await unload(s.model);
  try {
    const llm = s.llm ?? makeClient(m.provider, m.model, key, profileForModel(m.model), env);
    const r = await makePlan(llm, s.root, s.task, {
      root: s.root,
      ledger,
      edits: [],
      shellTimeoutMs: 60_000,
      ask: async () => {
        throw new Error('the planner cannot ask');
      },
      approveDestructive: async () => false,
    });
    const usd = m.model.cost ? costOf(r.usage, m.model.cost) : undefined;
    ledger.append(r.plan ? 'planned' : 'plan_failed', {
      from: env.ANU_PLANNER,
      ms: Date.now() - t0,
      turns: r.turns,
      usage: r.usage,
      ...(usd !== undefined ? { usd } : {}),
      ...(r.plan ? { chars: r.plan.length } : { reason: 'no plan in the answer' }),
    });
    const spent = `${r.usage.prompt} tokens in, ${r.usage.completion} out${usd !== undefined ? `, ${formatCost(usd)}` : ''}, ${Math.round((Date.now() - t0) / 1000)} s`;
    s.err(r.plan ? `  plan ready (${spent})` : `  no plan from ${env.ANU_PLANNER} (${spent}); going on without one`);
    return r.plan ? save(s, r.plan) : undefined;
  } catch (e) {
    ledger.append('plan_failed', { from: env.ANU_PLANNER, ms: Date.now() - t0, reason: (e as Error).message });
    s.err(`  the planner failed: ${(e as Error).message}; going on without a plan`);
    return undefined;
  } finally {
    if (swap) await unload(m.model.id);
  }
}
