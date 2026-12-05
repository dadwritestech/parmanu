/**
 * A small MCP server for tests. handle() answers one JSON-RPC message; run as a script, it serves stdio.
 * Tools: echo (read-only), fail (an error result). Resource: note://hello. Prompt: review <file> [focus].
 */
type Json = Record<string, unknown>;

export function handle(m: Json): Json | null {
  if (m.id === undefined) return null;
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: m.id, result });
  const p = (m.params ?? {}) as Json;
  switch (m.method) {
    case 'initialize':
      return ok({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: { name: 'test-server', version: '1.0.0' },
      });
    case 'tools/list':
      // Two pages, so the client must follow nextCursor.
      return p.cursor
        ? ok({ tools: [{ name: 'fail', description: 'Always fails', inputSchema: { type: 'object', properties: {} } }] })
        : ok({
            tools: [
              {
                name: 'echo',
                description: 'Echoes text',
                inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
                annotations: { readOnlyHint: true },
              },
            ],
            nextCursor: 'page2',
          });
    case 'tools/call': {
      const args = (p.arguments ?? {}) as Json;
      if (p.name === 'echo') return ok({ content: [{ type: 'text', text: `echo: ${String(args.text)}` }] });
      if (p.name === 'fail') return ok({ content: [{ type: 'text', text: 'it broke' }], isError: true });
      return { jsonrpc: '2.0', id: m.id, error: { code: -32602, message: `Unknown tool ${String(p.name)}` } };
    }
    case 'resources/list':
      return ok({ resources: [{ uri: 'note://hello', name: 'Hello note', mimeType: 'text/plain' }] });
    case 'resources/read':
      return p.uri === 'note://hello'
        ? ok({ contents: [{ uri: 'note://hello', mimeType: 'text/plain', text: 'hello world' }] })
        : { jsonrpc: '2.0', id: m.id, error: { code: -32002, message: 'Resource not found' } };
    case 'prompts/list':
      return ok({
        prompts: [
          {
            name: 'review',
            description: 'Review a file',
            arguments: [
              { name: 'file', required: true },
              { name: 'focus', required: false },
            ],
          },
        ],
      });
    case 'prompts/get': {
      const a = (p.arguments ?? {}) as Record<string, string>;
      return ok({ messages: [{ role: 'user', content: { type: 'text', text: `Review ${a.file}${a.focus ? ` for ${a.focus}` : ''}.` } }] });
    }
    case 'ping':
      return ok({});
    default:
      return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Method not found: ${String(m.method)}` } };
  }
}

if (import.meta.main) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d: string) => {
    buf += d;
    let nl = buf.indexOf('\n');
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        const r = handle(JSON.parse(line) as Json);
        if (r) process.stdout.write(`${JSON.stringify(r)}\n`);
      }
      nl = buf.indexOf('\n');
    }
  });
}
