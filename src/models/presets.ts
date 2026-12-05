export type Api = 'openai-completions' | 'anthropic-messages';

export interface Preset {
  baseUrl: string;
  api: Api;
  /** The environment variable that holds the key when auth.json has none. */
  keyEnv: string;
}

/**
 * Hosted providers parmanu knows out of the box. Azure OpenAI and Bedrock are not here: their URLs name your resource
 * or region, so they go in models.json (`"auth": "azure-ad"` or `"aws-sigv4"`; docs/cloud.md).
 */
export const PRESETS: Record<string, Preset> = {
  openai: { baseUrl: 'https://api.openai.com/v1', api: 'openai-completions', keyEnv: 'OPENAI_API_KEY' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', api: 'anthropic-messages', keyEnv: 'ANTHROPIC_API_KEY' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', api: 'openai-completions', keyEnv: 'OPENROUTER_API_KEY' },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', api: 'openai-completions', keyEnv: 'GROQ_API_KEY' },
  together: { baseUrl: 'https://api.together.xyz/v1', api: 'openai-completions', keyEnv: 'TOGETHER_API_KEY' },
  google: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', api: 'openai-completions', keyEnv: 'GEMINI_API_KEY' },
};

export const presetFor = (name: string): Preset | undefined => (Object.hasOwn(PRESETS, name) ? PRESETS[name] : undefined);
