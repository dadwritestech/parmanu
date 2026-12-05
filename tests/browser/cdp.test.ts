import { afterEach, describe, expect, test } from 'bun:test';
import { Cdp } from '../../src/browser/cdp';

const failure = (p: Promise<unknown>) => p.then(() => 'resolved', (e: Error) => e.message);

/** A fake browser endpoint: Echo answers its params, Fail an error, Slow never, Emit an event first, Bye hangs up. */
function fakeBrowser() {
  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      return srv.upgrade(req) ? undefined : new Response('no', { status: 400 });
    },
    websocket: {
      message(ws, raw) {
        const m = JSON.parse(String(raw)) as { id: number; method: string; params?: unknown; sessionId?: string };
        const reply = (x: object) => ws.send(JSON.stringify({ id: m.id, ...(m.sessionId ? { sessionId: m.sessionId } : {}), ...x }));
        if (m.method === 'Echo') reply({ result: { got: m.params ?? null, session: m.sessionId ?? null } });
        else if (m.method === 'Fail') reply({ error: { code: -32000, message: 'nope' } });
        else if (m.method === 'Emit') {
          ws.send(JSON.stringify({ method: 'Thing.happened', params: { n: 1 }, sessionId: 's1' }));
          ws.send(JSON.stringify({ method: 'Thing.happened', params: { n: 2 } }));
          reply({ result: {} });
        } else if (m.method === 'Bye') ws.close();
      },
    },
  });
  servers.push(server);
  return `ws://127.0.0.1:${server.port}/devtools/browser/x`;
}
const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

describe('Cdp', () => {
  test('requests get their own answers, with or without a session', async () => {
    const cdp = await Cdp.connect(fakeBrowser());
    const [a, b] = await Promise.all([cdp.send('Echo', { x: 1 }), cdp.send('Echo', { x: 2 }, 'sess-9')]);
    expect(a).toEqual({ got: { x: 1 }, session: null });
    expect(b).toEqual({ got: { x: 2 }, session: 'sess-9' });
    expect(await cdp.send('Echo')).toEqual({ got: null, session: null });
    cdp.close();
    expect(cdp.closed).toBe(true);
  });

  test('errors and timeouts name the method', async () => {
    const cdp = await Cdp.connect(fakeBrowser());
    expect(await failure(cdp.send('Fail'))).toBe('Fail: nope');
    expect(await failure(cdp.send('Slow', {}, undefined, 200))).toBe('Slow timed out after 200ms');
    cdp.close();
  });

  test('events reach their handlers with the session; on() returns an unsubscribe; waitFor() takes a filter', async () => {
    const cdp = await Cdp.connect(fakeBrowser());
    const seen: Array<[unknown, string | undefined]> = [];
    const off = cdp.on('Thing.happened', (p, s) => seen.push([p, s]));
    const second = cdp.waitFor('Thing.happened', (p) => (p as { n: number }).n === 2, 2_000);
    await cdp.send('Emit');
    expect(await second).toEqual({ n: 2 });
    expect(seen).toEqual([
      [{ n: 1 }, 's1'],
      [{ n: 2 }, undefined],
    ]);
    off();
    await cdp.send('Emit');
    expect(seen).toHaveLength(2);
    expect(await failure(cdp.waitFor('Never.happens', undefined, 150))).toBe('Never.happens did not happen within 150ms');
    cdp.close();
  });

  test('a closed connection fails what is waiting and what comes after', async () => {
    const cdp = await Cdp.connect(fakeBrowser());
    const slow = cdp.send('Slow');
    await failure(cdp.send('Bye', {}, undefined, 300));
    expect(await failure(slow)).toBe('Slow: the browser connection closed');
    expect(cdp.closed).toBe(true);
    expect(await failure(cdp.send('Echo'))).toBe('Echo: the browser connection closed');
  });

  test('connecting to nothing is an error that says so', async () => {
    const msg = await failure(Cdp.connect('ws://127.0.0.1:9/devtools/browser/none', 2_000));
    expect(msg).toStartWith('could not connect to the browser at ws://127.0.0.1:9/devtools/browser/none');
  });
});
