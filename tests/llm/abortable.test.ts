import { describe, expect, test } from 'bun:test';
import { AbortableLLM, Interrupted } from '../../src/llm/abortable';
import { InfraError } from '../../src/llm/client';
import type { ChatRequest, ChatResult, LLM } from '../../src/llm/types';

class Slow implements LLM {
  calls = 0;
  async chat(req: ChatRequest): Promise<ChatResult> {
    this.calls++;
    await new Promise<void>((res, rej) => {
      const t = setTimeout(res, 5000);
      req.signal?.addEventListener('abort', () => {
        clearTimeout(t);
        rej(new Error('aborted'));
      });
    });
    return { content: 'late', toolCalls: [], parseFailures: 0, usage: { prompt: 0, completion: 0 } };
  }
}

describe('AbortableLLM', () => {
  test('abort turns the request in flight into Interrupted; later requests fail at once until reset', async () => {
    const s = new Slow();
    const llm = new AbortableLLM(s);
    const p = llm.chat({ messages: [] });
    setTimeout(() => llm.abort(), 50);
    await expect(p).rejects.toBeInstanceOf(Interrupted);
    await expect(llm.chat({ messages: [] })).rejects.toBeInstanceOf(Interrupted);
    expect(s.calls).toBe(1);
    expect(llm.aborted).toBe(true);
    llm.reset();
    expect(llm.aborted).toBe(false);
  });

  test('errors that are not an abort pass through unchanged', async () => {
    const llm = new AbortableLLM({
      chat: async () => {
        throw new InfraError('server down');
      },
    });
    await expect(llm.chat({ messages: [] })).rejects.toBeInstanceOf(InfraError);
  });
});
