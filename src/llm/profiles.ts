export interface Profile {
  model: string;
  ctxTarget: number;
  /** The output limit to start at. Reasoning models think inside it, so the client raises it when replies get cut off. */
  maxOutput: number;
  /** The highest the client raises the output limit to. */
  maxOutputCeiling: number;
  /** Hidden-reasoning tokens allowed per reply; the server then closes the thinking block. -1 means no cap. */
  thinkBudget: number;
  /** Unset: the request carries no temperature and the server uses the model's own sampling defaults, as claude-code does. */
  temperature?: number;
  timeoutMs: number;
  chatTemplateKwargs?: Record<string, unknown>;
  toolMode: 'native' | 'text';
}

const DEFAULT: Omit<Profile, 'model'> = {
  ctxTarget: 8000,
  maxOutput: 8192,
  maxOutputCeiling: 16384,
  thinkBudget: 3072,
  timeoutMs: 180_000,
  toolMode: 'native',
};

// Later entries win. The router swaps models, so large ones need time to load.
const OVERRIDES: Array<[RegExp, Partial<Profile>]> = [
  [/^gemma/i, { chatTemplateKwargs: { enable_thinking: false } }],
  [/qwen3\.6-35b/i, { timeoutMs: 300_000 }],
  [/27b|31b/i, { timeoutMs: 600_000 }],
  // Its template thinks at xhigh when no level is sent, which took over four times the tokens of medium.
  [/qwen3\.8-27b/i, { chatTemplateKwargs: { reasoning_effort: 'medium' } }],
  // Large models handle long context well; trimming history at 6k made them re-read the same files every few turns.
  [/(?<![\d.])(2[4-9]|[3-9]\d|\d{3})b/i, { ctxTarget: 24_000 }],
];

export function profileFor(model: string): Profile {
  let p: Profile = { model, ...DEFAULT };
  for (const [re, o] of OVERRIDES) if (re.test(model)) p = { ...p, ...o };
  return p;
}

/** ANU_TEMPERATURE pins the sampling temperature (claude-code sends 1.0); unset or invalid keeps the profile's. */
export function withEnvTemperature(p: Profile, env: Record<string, string | undefined>): Profile {
  const raw = env.ANU_TEMPERATURE;
  const t = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(t) && t >= 0 && t <= 2 ? { ...p, temperature: t } : p;
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh'];

/** Whether ANU_EFFORT names something to do; it then wins over the chat's thinking level. */
export const hasEnvEffort = (env: Record<string, string | undefined>): boolean =>
  env.ANU_EFFORT === 'model' || EFFORTS.includes(env.ANU_EFFORT ?? '');

/** ANU_EFFORT sets the thinking level the model's chat template is asked for; "model" leaves it to the template. */
export function withEnvEffort(p: Profile, env: Record<string, string | undefined>): Profile {
  if (!hasEnvEffort(env)) return p;
  const { reasoning_effort: _own, ...rest } = p.chatTemplateKwargs ?? {};
  return { ...p, chatTemplateKwargs: env.ANU_EFFORT === 'model' ? rest : { ...rest, reasoning_effort: env.ANU_EFFORT } };
}
