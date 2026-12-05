import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LspRpc } from './rpc';
import { type Pick, type Which, languageId, serverFor } from './servers';

export interface Position {
  line: number;
  character: number;
}
export interface Range {
  start: Position;
  end: Position;
}
export interface Diagnostic {
  range: Range;
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

/** A failure the model should read: no server, a server that did not start, a request that failed. */
export class LspError extends Error {}

export interface LspOptions {
  /** Extension -> command, from ANU_LSP_SERVERS. */
  servers?: Record<string, string[]>;
  which?: Which;
  /** How long a request may take (ms). */
  timeoutMs?: number;
  /** How long to wait for a server to publish a file's diagnostics (ms). */
  diagnosticsMs?: number;
  spawn?: (command: string[], cwd: string) => LspRpc;
}

interface Doc {
  version: number;
  text: string;
}
interface Client {
  name: string;
  rpc: LspRpc;
  ready: Promise<void>;
  open: Map<string, Doc>;
  diags: Map<string, Diagnostic[]>;
  waiting: Map<string, Array<() => void>>;
}

const CAPABILITIES = {
  textDocument: {
    synchronization: { didSave: false, dynamicRegistration: false },
    publishDiagnostics: { relatedInformation: false },
    hover: { contentFormat: ['plaintext', 'markdown'] },
    definition: { linkSupport: true },
    references: {},
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
  },
  workspace: { workspaceFolders: true, configuration: true, symbol: {} },
};

/** One key per file however a server spells its URI (file:///d%3A/x and file:///D:/x are the same file). */
export function uriKey(uri: string): string {
  try {
    const p = fileURLToPath(uri);
    return process.platform === 'win32' ? p.toLowerCase() : p;
  } catch {
    return uri;
  }
}

/**
 * The language servers of one session. Each starts on first use (one per command), is initialized with the project
 * root, and is kept in step with the files it is asked about: didOpen the first time, didChange (the whole text)
 * when the file on disk changed. Diagnostics are collected as the servers publish them. close() stops them all.
 */
export class LspManager {
  private clients = new Map<string, Client>();

  constructor(
    private root: string,
    private o: LspOptions = {},
  ) {}

  /** The server for a file, without starting it. */
  pick(abs: string): Pick {
    return serverFor(abs, this.o.servers ?? {}, this.o.which);
  }

  private client(abs: string): Client {
    const p = this.pick(abs);
    if (p.kind === 'none') {
      throw new LspError(`no language server is set up for .${p.ext} files; add one with ANU_LSP_SERVERS, e.g. anu config set env.ANU_LSP_SERVERS '{"${p.ext}":["<server>","--stdio"]}'`);
    }
    if (p.kind === 'missing') {
      throw new LspError(`no ${p.langId} language server is installed. Install ${p.candidates.map((c) => `${c.name} (${c.install})`).join(' or ')}`);
    }
    const key = p.def.command.join(' ');
    const have = this.clients.get(key);
    if (have && !have.rpc.gone) return have;
    const command = [p.bin, ...p.def.command.slice(1)];
    const rpc = this.o.spawn ? this.o.spawn(command, this.root) : LspRpc.spawn(command, this.root, this.o.timeoutMs);
    const c: Client = { name: p.def.name, rpc, ready: Promise.resolve(), open: new Map(), diags: new Map(), waiting: new Map() };
    rpc.on('textDocument/publishDiagnostics', (params) => {
      const { uri, diagnostics } = params as { uri: string; diagnostics?: Diagnostic[] };
      const k = uriKey(uri);
      c.diags.set(k, diagnostics ?? []);
      for (const w of c.waiting.get(k) ?? []) w();
      c.waiting.delete(k);
    });
    c.ready = this.initialize(rpc).catch((e: Error) => {
      this.clients.delete(key);
      const err = rpc.stderr.slice(-3).join(' | ');
      throw new LspError(`${p.def.name} did not start: ${e.message}${err ? ` (${err})` : ''}`);
    });
    this.clients.set(key, c);
    return c;
  }

  private async initialize(rpc: LspRpc): Promise<void> {
    const uri = pathToFileURL(this.root).href;
    await rpc.request('initialize', {
      processId: process.pid,
      clientInfo: { name: 'parmanu' },
      rootUri: uri,
      rootPath: this.root,
      workspaceFolders: [{ uri, name: basename(this.root) }],
      capabilities: CAPABILITIES,
    });
    rpc.notify('initialized', {});
  }

  /** Sends the file's text from disk: didOpen the first time, didChange when it changed. changed: something was sent. */
  private sync(c: Client, abs: string): { uri: string; changed: boolean } {
    const uri = pathToFileURL(abs).href;
    const k = uriKey(uri);
    let text: string;
    try {
      text = readFileSync(abs, 'utf8');
    } catch {
      throw new LspError(`no such file: ${abs}`);
    }
    const doc = c.open.get(k);
    if (!doc) {
      c.open.set(k, { version: 1, text });
      c.rpc.notify('textDocument/didOpen', { textDocument: { uri, languageId: languageId(abs), version: 1, text } });
      return { uri, changed: true };
    }
    if (doc.text === text) return { uri, changed: false };
    doc.version++;
    doc.text = text;
    c.rpc.notify('textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
    return { uri, changed: true };
  }

  private async ready(abs: string): Promise<Client> {
    const c = this.client(abs);
    await c.ready;
    return c;
  }

  private ask(c: Client, method: string, params: unknown): Promise<unknown> {
    return c.rpc.request(method, params).catch((e: Error) => {
      throw new LspError(`${c.name}: ${e.message}`);
    });
  }

  /** A request about one file (its textDocument is added), after the file is synced. */
  async request(abs: string, method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const c = await this.ready(abs);
    const { uri } = this.sync(c, abs);
    return this.ask(c, method, { textDocument: { uri }, ...params });
  }

  /** A request about the whole workspace (workspace/symbol), to the server for `abs`'s language. */
  async workspace(abs: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    return this.ask(await this.ready(abs), method, params);
  }

  /** The file's diagnostics after its current text is synced; waits for the server to publish them. */
  async diagnostics(abs: string): Promise<Diagnostic[]> {
    const c = await this.ready(abs);
    const { uri, changed } = this.sync(c, abs);
    const k = uriKey(uri);
    if (changed || !c.diags.has(k)) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, this.o.diagnosticsMs ?? 5_000);
        c.waiting.set(k, [
          ...(c.waiting.get(k) ?? []),
          () => {
            clearTimeout(t);
            resolve();
          },
        ]);
      });
    }
    return c.diags.get(k) ?? [];
  }

  /** The names of the servers that are running. */
  running(): string[] {
    return [...this.clients.values()].filter((c) => !c.rpc.gone).map((c) => c.name);
  }

  async close(): Promise<void> {
    const all = [...this.clients.values()];
    this.clients.clear();
    await Promise.all(all.map((c) => c.rpc.close()));
  }
}
