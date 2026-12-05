import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { contentText, HttpTransport, McpClient, sseData, StdioTransport } from '../../src/mcp/client';
import { handle } from '../helpers/mcp-server';

const SERVER = join(import.meta.dir, '..', 'helpers', 'mcp-server.ts');

describe('MCP client', () => {
  test('stdio: the handshake, paged tools/list, a tool call, a resource and a prompt', async () => {
    const c = new McpClient(new StdioTransport(process.execPath, [SERVER], {}, process.cwd()), 10_000, process.cwd());
    try {
      await c.initialize();
      expect(c.serverInfo.name).toBe('test-server');
      expect((await c.listTools()).map((t) => t.name)).toEqual(['echo', 'fail']);
      expect(contentText((await c.callTool('echo', { text: 'hi' })).content)).toBe('echo: hi');
      expect((await c.callTool('fail', {})).isError).toBe(true);
      // Plain then() here: bun's expect().rejects stalls the child's stdout events on Windows.
      expect(await c.callTool('nope', {}).then(() => '', (e: Error) => e.message)).toBe('Unknown tool nope');
      expect((await c.readResource('note://hello'))[0]!.text).toBe('hello world');
      expect(contentText([(await c.getPrompt('review', { file: 'a.ts' }))[0]!.content])).toBe('Review a.ts.');
    } finally {
      await c.close();
    }
  }, 20_000);

  test('a stdio server that exits fails its pending and later requests with the reason', async () => {
    const c = new McpClient(new StdioTransport(process.execPath, ['-e', 'console.error("boom"); process.exit(3)'], {}, process.cwd()), 10_000, process.cwd());
    expect(await c.initialize().then(() => '', (e: Error) => e.message)).toMatch(/exited with code 3/);
    expect(c.closedReason).toContain('boom');
  }, 20_000);

  test('sseData splits events and keeps the unfinished tail', () => {
    expect(sseData('event: message\ndata: {"a":1}\n\ndata: {"b":\ndata: 2}\n\ndata: {"c"')).toEqual({ events: ['{"a":1}', '{"b":\n2}'], rest: 'data: {"c"' });
  });

  test('http: JSON and event-stream answers; the session id and protocol version go back on later requests', async () => {
    const seen: Array<{ session: string | null; protocol: string | null }> = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        if (req.method === 'DELETE') return new Response(null, { status: 200 });
        seen.push({ session: req.headers.get('mcp-session-id'), protocol: req.headers.get('mcp-protocol-version') });
        const msg = (await req.json()) as Record<string, unknown>;
        const r = handle(msg);
        if (!r) return new Response(null, { status: 202 });
        const headers = { 'Mcp-Session-Id': 'sess-1' };
        if (msg.method === 'tools/call') {
          return new Response(`event: message\ndata: ${JSON.stringify(r)}\n\n`, { headers: { ...headers, 'Content-Type': 'text/event-stream' } });
        }
        return Response.json(r, { headers });
      },
    });
    const c = new McpClient(new HttpTransport(`http://127.0.0.1:${server.port}/mcp`, { 'X-Key': 'k' }), 10_000, process.cwd());
    try {
      await c.initialize();
      expect(contentText((await c.callTool('echo', { text: 'web' })).content)).toBe('echo: web');
      expect(seen[0]).toEqual({ session: null, protocol: null });
      expect(seen.at(-1)).toEqual({ session: 'sess-1', protocol: '2025-06-18' });
    } finally {
      await c.close();
      server.stop(true);
    }
  });

  test('http: a 401 says where the key goes', async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response('no', { status: 401 }) });
    const c = new McpClient(new HttpTransport(`http://127.0.0.1:${server.port}/mcp`, {}), 10_000, process.cwd());
    try {
      await expect(c.initialize()).rejects.toThrow('HTTP 401 (the server wants a key: set headers in its MCP config)');
    } finally {
      server.stop(true);
    }
  });
});
