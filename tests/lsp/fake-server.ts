// A tiny language server for the tests. It keeps the open documents, reports a diagnostic for every line that
// contains BAD, and answers the navigation requests with fixed results built from the document's text.
let buf = Buffer.alloc(0);
const docs = new Map<string, string>();
let configAsked = false;

function send(msg: Record<string, unknown>) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8');
  process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
}

function publish(uri: string) {
  const lines = (docs.get(uri) ?? '').split('\n');
  const diagnostics = lines.flatMap((l, i) =>
    l.includes('BAD')
      ? [{ range: { start: { line: i, character: l.indexOf('BAD') }, end: { line: i, character: l.indexOf('BAD') + 3 } }, severity: 1, message: 'BAD is not allowed', source: 'fake' }]
      : l.includes('MEH')
        ? [{ range: { start: { line: i, character: 0 }, end: { line: i, character: 3 } }, severity: 2, message: 'MEH is discouraged' }]
        : [],
  );
  send({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics } });
}

const at = (uri: string, line: number, character: number) => ({ uri, range: { start: { line, character }, end: { line, character: character + 1 } } });

function answer(id: number, method: string, params: Record<string, any>) {
  const uri = params.textDocument?.uri as string;
  switch (method) {
    case 'initialize':
      return send({ id, result: { capabilities: { definitionProvider: true }, serverInfo: { name: 'fake' } } });
    case 'textDocument/definition':
      return send({ id, result: [at(uri, 0, 2)] });
    case 'textDocument/references':
      return send({ id, result: [at(uri, 0, 2), at(uri, 1, 0)] });
    case 'textDocument/hover':
      return send({ id, result: { contents: { kind: 'markdown', value: '```ts\nconst answer: number\n```' } } });
    case 'textDocument/documentSymbol':
      return send({
        id,
        result: [
          {
            name: 'Box',
            kind: 5,
            range: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } },
            selectionRange: { start: { line: 0, character: 6 }, end: { line: 0, character: 9 } },
            children: [{ name: 'open', kind: 6, range: { start: { line: 1, character: 2 }, end: { line: 1, character: 9 } }, selectionRange: { start: { line: 1, character: 2 }, end: { line: 1, character: 6 } } }],
          },
        ],
      });
    case 'workspace/symbol':
      return send({ id, result: [{ name: `${params.query}Thing`, kind: 12, location: at([...docs.keys()][0] ?? 'file:///nowhere.ts', 1, 0) }] });
    case 'shutdown':
      return send({ id, result: null });
    case 'slow':
      return;
    case 'config':
      return send({ id, result: configAsked });
    default:
      return send({ id, error: { code: -32601, message: `no method ${method}` } });
  }
}

function handle(msg: Record<string, any>) {
  if (msg.method === undefined) {
    if (msg.id === 'cfg') configAsked = Array.isArray(msg.result) && msg.result.length === 1;
    return;
  }
  if (msg.id !== undefined) return answer(msg.id, msg.method, msg.params ?? {});
  const p = msg.params ?? {};
  if (msg.method === 'initialized') send({ id: 'cfg', method: 'workspace/configuration', params: { items: [{ section: 'fake' }] } });
  if (msg.method === 'textDocument/didOpen') {
    docs.set(p.textDocument.uri, p.textDocument.text);
    publish(p.textDocument.uri);
  }
  if (msg.method === 'textDocument/didChange') {
    docs.set(p.textDocument.uri, p.contentChanges[0].text);
    publish(p.textDocument.uri);
  }
  if (msg.method === 'exit') process.exit(0);
}

process.stdin.on('data', (d: Buffer) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const end = buf.indexOf('\r\n\r\n');
    if (end < 0) return;
    const len = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, end).toString())![1]);
    if (buf.length < end + 4 + len) return;
    const body = buf.subarray(end + 4, end + 4 + len).toString('utf8');
    buf = buf.subarray(end + 4 + len);
    handle(JSON.parse(body));
  }
});
