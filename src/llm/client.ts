import type { Profile } from './profiles';
import { type Delta, readStream } from './stream';
import { parseToolCallsFromText } from './toolparse';
import type { ChatRequest, ChatResult, LLM, Message, ToolCall, ToolSchema } from './types';

export class InfraError extends Error {}

/** The server refused the request because the prompt does not fit its context window. Recoverable: compact and retry. */
export class ContextOverflowError extends InfraError {
  constructor(message: string, readonly nCtx?: number, readonly promptTokens?: number) {
    super(message);
  }
}

/** Reads a 4xx body; returns the window size it names (if any) when the body is a context-overflow error, else undefined. */
export function parseContextOverflow(body: string): { nCtx?: number; promptTokens?: number } | undefined {
  if (!/exceed_context_size|context (size|length|window)|maximum context|too many tokens|prompt is too long/i.test(body)) return undefined;
  const out: { nCtx?: number; promptTokens?: number } = {};
  try {
    const e = JSON.parse(body)?.error;
    if (typeof e?.n_ctx === 'number') out.nCtx = e.n_ctx;
    if (typeof e?.n_prompt_tokens === 'number') out.promptTokens = e.n_prompt_tokens;
  } catch {}
  if (out.nCtx === undefined) {
    const m = /(?:context (?:length|size|window)|n_ctx)\D{0,24}?(\d{3,7})/i.exec(body);
    if (m) out.nCtx = Number(m[1]);
  }
  return out;
}


export interface ClientOptions {
  baseUrl: string;
  apiKey?: string;
  profile: Profile;
  fetchFn?: typeof fetch;
  retries?: number;
  backoffMs?: number;
  /** Extra request headers (models.json provider headers, e.g. Azure's api-key). */
  headers?: Record<string, string>;
}

function toWire(m: Message): Record<string, unknown> {
  if (m.role === 'tool') return { role: 'tool', content: m.content, tool_call_id: m.toolCallId };
  if (m.role === 'assistant' && m.toolCalls?.length) {
    return {
      role: 'assistant',
      content: m.content || null,
      ...(m.reasoning ? { reasoning_content: m.reasoning } : {}),
      tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })),
    };
  }
  return { role: m.role, content: withImages(m), ...(m.role === 'assistant' && m.reasoning ? { reasoning_content: m.reasoning } : {}) };
}

/** The message's text, or OpenAI content parts (text, then each image as a data URL) when it carries images. */
function withImages(m: Message): string | Record<string, unknown>[] {
  if (!m.images?.length) return m.content;
  return [
    { type: 'text', text: m.content },
    ...m.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.data}` } })),
  ];
}

function toTextMode(msgs: Message[], tools: ToolSchema[]): Record<string, unknown>[] {
  const toolDoc = tools.length
    ? `\n\n# Tools\nCall exactly one tool per reply, in this format:\n<tool_call>{"name": "<tool>", "arguments": {...}}</tool_call>\nAvailable tools:\n` +
      tools.map((t) => `- ${t.name}: ${t.description} Parameters: ${JSON.stringify(t.parameters)}`).join('\n')
    : '';
  return msgs.map((m, i) => {
    if (m.role === 'system' && i === 0) return { role: 'system', content: m.content + toolDoc };
    if (m.role === 'tool') return { role: 'user', content: `Tool result:\n${m.content}` };
    if (m.role === 'assistant' && m.toolCalls?.length) {
      const calls = m.toolCalls.map((c) => `<tool_call>${JSON.stringify({ name: c.name, arguments: c.args })}</tool_call>`).join('\n');
      return { role: 'assistant', content: `${m.content}\n${calls}`.trim() };
    }
    return { role: m.role, content: withImages(m) };
  });
}

/** Injected before the end-of-thinking tag when the budget runs out, so the reply turns to action. */
const THINK_BUDGET_MESSAGE = '\n\nI have thought enough. Now I act: one tool call.\n';

export class OpenAIClient implements LLM {
  /** Raised for the rest of the run once a reply is cut off: a model that thinks long once will do it again. */
  private maxOut: number;
  /** enable_thinking values the server refuses without a matching reasoning effort (Qwen4 started with a fixed effort). */
  private needsEffort = new Set<unknown>();
  /** Each piece of a reply as it arrives (chat). When set, requests stream; the result is the same either way. */
  onDelta?: (d: Delta) => void;

  constructor(private o: ClientOptions) {
    this.maxOut = o.profile.maxOutput;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const usage = { prompt: 0, completion: 0 };
    for (;;) {
      const r = await this.once(req, req.maxTokens ?? this.maxOut);
      usage.prompt += r.usage.prompt;
      usage.completion += r.usage.completion;
      const ceiling = this.o.profile.maxOutputCeiling;
      if (!r.truncated || req.maxTokens !== undefined || this.maxOut >= ceiling) return { ...r, usage };
      this.maxOut = Math.min(this.maxOut * 2, ceiling);
    }
  }

  private async once(req: ChatRequest, maxTokens: number): Promise<ChatResult> {
    const p = this.o.profile;
    const textMode = p.toolMode === 'text';
    const body: Record<string, unknown> = {
      model: p.model,
      messages: textMode ? toTextMode(req.messages, req.tools ?? []) : req.messages.map(toWire),
      temperature: req.temperature ?? p.temperature,
      max_tokens: maxTokens,
    };
    if (!textMode && req.tools?.length) {
      body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    }
    const kwargs: Record<string, unknown> = { ...p.chatTemplateKwargs, ...(req.think === undefined ? {} : { enable_thinking: req.think }) };
    // Only a model known to take a level is sent one, and a request that asks for no thinking carries none.
    if (req.think === false) delete kwargs.reasoning_effort;
    else if (req.effort && kwargs.reasoning_effort !== undefined) kwargs.reasoning_effort = req.effort;
    if (Object.keys(kwargs).length) body.chat_template_kwargs = this.withEffort(kwargs);
    // Without a cap a reasoning model can think for minutes on one tool call; llama-server ends the block at the budget.
    const budget = req.thinkBudget ?? p.thinkBudget;
    if (req.think !== false && budget > 0) {
      body.thinking_budget_tokens = budget;
      body.reasoning_budget_message = req.budgetMessage ?? THINK_BUDGET_MESSAGE;
    }

    const json = await this.post(body, req.signal, req.timeoutMs);
    const choice = json?.choices?.[0] ?? {};
    const msg = choice.message ?? {};
    const content: string = msg.content ?? '';
    let parseFailures = 0;
    let toolCalls: ToolCall[] = [];
    for (const tc of msg.tool_calls ?? []) {
      try {
        toolCalls.push({ id: tc.id ?? `call_${toolCalls.length}`, name: tc.function.name, args: JSON.parse(tc.function.arguments || '{}') });
      } catch {
        parseFailures++;
      }
    }
    if (toolCalls.length === 0 && parseFailures === 0) {
      const r = parseToolCallsFromText(content);
      toolCalls = r.calls;
      parseFailures += r.failures;
    }
    // A tool call written inside the thinking block is dropped by llama.cpp's parser (llama.cpp #20837) and the reply
    // looks like a silent stop. Recover it from the reasoning text.
    const reasoning: string = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '';
    if (toolCalls.length === 0 && parseFailures === 0 && reasoning.includes('<tool_call>')) {
      const r = parseToolCallsFromText(reasoning);
      toolCalls = r.calls;
    }
    // A reply cut off at the output limit may end in a half-written call; acting on it writes broken files.
    const cut = choice.finish_reason === 'length';
    if (cut) toolCalls = [];
    const t = json?.timings;
    return {
      content,
      ...(reasoning && !reasoning.includes('<tool_call>') ? { reasoning } : {}),
      toolCalls,
      parseFailures,
      truncated: cut,
      usage: { prompt: json?.usage?.prompt_tokens ?? 0, completion: json?.usage?.completion_tokens ?? 0 },
      ...(t && typeof t.cache_n === 'number' ? { cache: { hit: t.cache_n, prompt: (t.prompt_n ?? 0) + t.cache_n } } : {}),
    };
  }

  private withEffort(kwargs: Record<string, unknown>): Record<string, unknown> {
    if (!this.needsEffort.has(kwargs.enable_thinking)) return kwargs;
    return { ...kwargs, reasoning_effort: kwargs.enable_thinking ? 'high' : 'off' };
  }

  private async post(body: Record<string, unknown>, signal?: AbortSignal, timeoutMs?: number): Promise<any> {
    const f = this.o.fetchFn ?? fetch;
    const retries = this.o.retries ?? 1;
    const backoff = this.o.backoffMs ?? 3000;
    const url = `${this.o.baseUrl.replace(/\/$/, '')}/chat/completions`;
    let lastErr = '';
    const limit = timeoutMs ?? this.o.profile.timeoutMs;
    let attempts = 0;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal?.aborted) break;
      attempts++;
      if (attempt > 0) await Bun.sleep(backoff * attempt);
      try {
        const res = await f(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...this.o.headers, ...(this.o.apiKey ? { authorization: `Bearer ${this.o.apiKey}` } : {}) },
          body: JSON.stringify(this.onDelta ? { ...body, stream: true, stream_options: { include_usage: true } } : body),
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(limit)]) : AbortSignal.timeout(limit),
          // Bun drops a response after 300 s of silence by default; a long non-streamed reply is silent until done.
          timeout: false,
        } as RequestInit);
        if (res.ok) return this.onDelta ? await readStream(res, this.onDelta) : await res.json();
        const text = await res.text().catch(() => '');
        const detail = text ? `: ${text.slice(0, 300)}` : '';
        lastErr = `HTTP ${res.status}`;
        const kwargs = body.chat_template_kwargs as Record<string, unknown> | undefined;
        if (kwargs && !this.needsEffort.has(kwargs.enable_thinking) && text.includes('Conflicting thinking settings')) {
          this.needsEffort.add(kwargs.enable_thinking);
          body.chat_template_kwargs = this.withEffort(kwargs);
          attempt--;
          continue;
        }
        if (res.status < 500 && res.status !== 408 && res.status !== 429) {
          const over = parseContextOverflow(text);
          if (over) throw new ContextOverflowError(`LLM request rejected: ${lastErr}${detail}`, over.nCtx, over.promptTokens);
          throw new InfraError(`LLM request rejected: ${lastErr}${detail}`);
        }
        lastErr += detail;
      } catch (e) {
        if (e instanceof InfraError) throw e;
        lastErr = (e as Error).name || 'network error';
        // The caller sized the limit to the time it has left; the same request would only run that time out again.
        if (timeoutMs !== undefined && lastErr === 'TimeoutError') break;
      }
    }
    throw new InfraError(`LLM request failed after ${attempts} attempts: ${lastErr}`);
  }
}