import { join } from 'node:path';
import { type AgentDeps, adaptiveThinkFromEnv, leanFromEnv, promptModeFromEnv, specAuditFromEnv, thinkFromEnv } from '../agent/agent';
import { callSiteFromEnv } from '../agent/callsite';
import { designFromEnv } from '../agent/design';
import { hangFromEnv } from '../agent/hang';
import { tidyFromEnv } from '../agent/trial';
import { casesFromEnv } from '../agent/cases';
import { checksFromEnv } from '../agent/checks';
import { reviewFromEnv } from '../agent/codereview';
import { startNudgeFromEnv } from '../agent/startnudge';
import { lookFromEnv } from '../agent/lookgate';
import { loopFromEnv } from '../agent/looper';
import { pageLoadFromEnv } from '../agent/pageload';
import { proveFromEnv } from '../agent/prove';
import { restartFromEnv } from '../agent/restart';
import { whyFromEnv } from '../agent/why';
import { detectWindow } from '../agent/window';
import type { RunDeps } from '../foreman/shared';
import { LibIndex } from '../libindex/index';
import { planTask, savedPlan } from './planning';
import { resolveVerifyCmd } from '../verify/verify';

export type Env = Record<string, string | undefined>;

export interface AgentSetup {
  base: RunDeps;
  baseUrl: string;
  model: string;
  apiKey: string | undefined;
  env: Env;
  runId: string;
  /**
   * Hand the agent its harness switches read from `env`, so it never reads process.env (chat and -p, whose env has
   * the settings applied). False for `anu run` / `resume`: they keep reading process.env as at a339c66.
   */
  explicit: boolean;
  /** The task to plan first, when a planner or a plan file is set (planning.ts); undefined for a resumed run. */
  planFor?: string;
  err(s: string): void;
}

/** Every AgentDeps field the agent would otherwise read from process.env. */
export function harnessFromEnv(env: Env): Partial<AgentDeps> {
  return {
    promptMode: promptModeFromEnv(env),
    loop: loopFromEnv(env),
    restart: restartFromEnv(env),
    lean: leanFromEnv(env),
    design: leanFromEnv(env) ? null : designFromEnv(env),
    callsite: callSiteFromEnv(env),
    hang: hangFromEnv(env),
    why: whyFromEnv(env),
    adaptiveThink: adaptiveThinkFromEnv(env),
  };
}

export async function buildAgentDeps(s: AgentSetup): Promise<{ deps: AgentDeps; close(): void }> {
  const { base, env } = s;
  const runDir = join(base.root, '.anu', 'runs', s.runId);
  // First, so that a local planner is out of memory again before the window check loads the builder.
  const plan = s.planFor
    ? await planTask({ root: base.root, task: s.planFor, env, model: s.model, baseUrl: s.baseUrl, runDir, ledger: base.ledger, err: s.err })
    : savedPlan(runDir);
  const win = await detectWindow(s.baseUrl, s.model, s.apiKey, env);
  if (win.source === 'default') s.err(`  (could not measure the context window; assuming ${win.tokens} tokens. Set ANU_CTX to override.)`);
  // The project's own test command, when anu.toml names one, gates finish and lets a second server slot race.
  const verify = resolveVerifyCmd(base.root, {});
  const projectVerify = verify?.source === 'config' ? verify.cmd : undefined;
  const raceEnv = env.ANU_RACE;
  const racing = Boolean(projectVerify) && raceEnv !== '0' && (raceEnv === '1' || (win.slots ?? 1) >= 2);
  // The installed libraries, indexed in the background: lookup answers from it and failed checks get hints.
  const lib = await LibIndex.open(base.root, { ledger: base.ledger, env });
  const deps: AgentDeps = {
    ...base,
    ...(lib ? { lib } : {}),
    ...(plan ? { plan } : {}),
    think: thinkFromEnv(env),
    // The spec audit is on for every real run; ANU_SPEC_AUDIT=0 (e.g. a larger model handing over a specified task) turns it off.
    specAudit: specAuditFromEnv(env),
    // Nothing broken, and a test that shows the fix, before a run may end; ANU_PROVE=1 turns it on.
    prove: proveFromEnv(env),
    // The model's own trial scripts leave the project when a run ends; ANU_TIDY=0 leaves them.
    tidy: tidyFromEnv(env),
    // The project's own type check and tests run before a run may end; ANU_CHECKS=1 turns it on.
    checks: checksFromEnv(env),
    // A fresh conversation checks the finished work against the request; ANU_REVIEW=1 turns it on.
    review: reviewFromEnv(env),
    // The cases the request names are listed before the work starts; ANU_CASES=1 turns it on, with ANU_REVIEW=1.
    caseList: casesFromEnv(env),
    // A reminder when time has gone and no project file has changed; ANU_START=1 turns it on.
    startNudge: startNudgeFromEnv(env),
    // A run that built a web page has it opened and used in a real browser before it may end; ANU_LOOK=1 turns it on.
    look: lookFromEnv(env),
    // A page that throws while loading cannot pass; ANU_PAGELOAD=0 turns this off.
    pageLoad: pageLoadFromEnv(env),
    window: win.tokens,
    sessionPath: join(runDir, 'session.jsonl'),
    ...(projectVerify ? { projectVerify } : {}),
    // One sampling lane per slot beyond the agent's: np=4 gives three. ANU_RACE_LANES overrides.
    ...(racing ? { race: { lanes: Number(env.ANU_RACE_LANES) || Math.max(1, (win.slots ?? 2) - 1) } } : {}),
    ...(s.explicit ? harnessFromEnv(env) : {}),
  };
  return { deps, close: () => lib?.close() };
}
