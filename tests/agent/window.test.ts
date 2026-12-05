import { describe, expect, test } from 'bun:test';
import { budgetFor, DEFAULT_WINDOW, detectWindow, windowFromArgs } from '../../src/agent/window';

const json = (body: unknown, ok = true) => async () => ({ ok, status: ok ? 200 : 404, json: async () => body }) as unknown as Response;

describe('window', () => {
  test('ctx-size is divided across parallel slots', () => {
    expect(windowFromArgs(['--ctx-size', '131072', '--parallel', '2'])).toBe(65536);
    expect(windowFromArgs(['-c', '200000'])).toBe(200000);
    expect(windowFromArgs(['--port', '1'])).toBeNull();
  });

  test('ANU_CTX wins, then /props, then /models, then the default', async () => {
    expect(await detectWindow('http://x/v1', 'm', undefined, { ANU_CTX: '9000' }, json({}) as never)).toEqual({ tokens: 9000, source: 'env' });
    const props = json({ default_generation_settings: { n_ctx: 252000 } });
    expect(await detectWindow('http://x/v1', 'm', undefined, {}, props as never)).toEqual({ tokens: 252000, source: 'props' });
    const two = json({ default_generation_settings: { n_ctx: 32768 }, total_slots: 2 });
    expect(await detectWindow('http://x/v1', 'm', undefined, {}, two as never)).toEqual({ tokens: 32768, source: 'props', slots: 2 });
    const models = (async (u: string) =>
      String(u).includes('/props') ? json({}, false)() : json({ data: [{ id: 'm', status: { args: ['--ctx-size', '65536'] } }] })()) as never;
    expect(await detectWindow('http://x/v1', 'm', undefined, {}, models)).toEqual({ tokens: 65536, source: 'models' });
    const down = (async () => {
      throw new Error('down');
    }) as never;
    expect(await detectWindow('http://x/v1', 'm', undefined, {}, down)).toEqual({ tokens: DEFAULT_WINDOW, source: 'default' });
  });

  test('budgets keep prompt plus reply inside the window, for small and large windows', () => {
    for (const w of [8192, 32768, 65536, 200_000, 252_000]) {
      const b = budgetFor(w, 16384);
      expect(b.hard + b.reserve).toBeLessThanOrEqual(w);
      expect(b.soft).toBeLessThanOrEqual(b.hard);
      expect(b.toolOutput).toBeGreaterThanOrEqual(1000);
      expect(b.toolOutput).toBeLessThanOrEqual(8000);
    }
    expect(budgetFor(200_000).hard).toBe(170_000);
  });
});
