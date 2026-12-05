import { BrowserError } from './launch';

/** A Chrome DevTools Protocol connection over one WebSocket (Bun's global WebSocket). */
export class Cdp {
  private ws: WebSocket | null = null;
  private _closed = false;
  private nextId = 1;

  /** Pending requests keyed by id: { resolve, reject, method, timer }. */
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; method: string; timer: ReturnType<typeof setTimeout> }>();

  /** Event handlers keyed by method name. */
  private handlers = new Map<string, Set<(params: any, sessionId?: string) => void>>();

  /** waitFor waiters keyed by method name: [{ method, resolve, reject, pred, timer }]. */
  private waiting = new Map<string, Array<{ method: string; resolve: (v: any) => void; reject: (e: Error) => void; pred: (params: any, sessionId?: string) => boolean; timer: ReturnType<typeof setTimeout> }>>();

  /** Opens the socket; rejects with BrowserError('could not connect to the browser at <url>: <reason>') on error or timeout. */
  static connect(wsUrl: string, timeoutMs = 10_000): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const cdp = new Cdp();

      try {
        cdp.ws = new WebSocket(wsUrl);
      } catch (e: any) {
        reject(new BrowserError(`could not connect to the browser at ${wsUrl}: ${e?.message ?? e}`));
        return;
      }

      let phase: 'connecting' | 'open' = 'connecting';

      const onConnClose = (e: CloseEvent) => {
        if (phase === 'connecting') {
          const reason = e.reason || 'timed out';
          reject(new BrowserError(`could not connect to the browser at ${wsUrl}: ${reason}`));
        }
      };

      const timer = setTimeout(() => {
        if (phase === 'connecting') {
          cdp.ws?.close();
          reject(new BrowserError(`could not connect to the browser at ${wsUrl}: timed out`));
        }
      }, timeoutMs);

      cdp.ws.onopen = () => {
        phase = 'open';
        clearTimeout(timer);
        cdp.ws!.onclose = null;
        cdp.ws!.onerror = null;
        cdp.wireSocket();
        resolve(cdp);
      };

      cdp.ws.onerror = () => {
        if (phase === 'connecting') {
          clearTimeout(timer);
          reject(new BrowserError(`could not connect to the browser at ${wsUrl}: could not connect`));
        }
      };

      cdp.ws.onclose = onConnClose;
    });
  }

  /** Sends a command (with sessionId when given) and resolves with its result. Default timeout 30000 ms. */
  send<T = any>(method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs = 30_000): Promise<T> {
    if (this._closed) {
      return Promise.reject(new BrowserError(`${method}: the browser connection closed`));
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const msg: Record<string, unknown> = { id, method };
      if (params) msg.params = params;
      if (sessionId) msg.sessionId = sessionId;

      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BrowserError(`${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, method, timer });

      const raw = JSON.stringify(msg);
      this.ws?.send(raw);
    });
  }

  /** Calls h for every event named method; returns a function that removes h. */
  on(method: string, h: (params: any, sessionId?: string) => void): () => void {
    let set = this.handlers.get(method);
    if (!set) {
      set = new Set();
      this.handlers.set(method, set);
    }
    set.add(h);
    return () => {
      set?.delete(h);
    };
  }

  /** Resolves with the params of the next event named method that passes pred (default: any). */
  waitFor(method: string, pred?: (params: any, sessionId?: string) => boolean, timeoutMs = 30_000): Promise<any> {
    const p = pred ?? (() => true);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // remove from waiting
        const arr = this.waiting.get(method);
        if (arr) {
          const idx = arr.findIndex((w) => w.resolve === resolve);
          if (idx >= 0) arr.splice(idx, 1);
        }
        reject(new BrowserError(`${method} did not happen within ${timeoutMs}ms`));
      }, timeoutMs);

      let arr = this.waiting.get(method);
      if (!arr) {
        arr = [];
        this.waiting.set(method, arr);
      }
      arr.push({ method, resolve, reject, pred: p, timer });
    });
  }

  get closed(): boolean {
    return this._closed;
  }

  close(): void {
    this._closed = true;
    this.ws?.close();
  }

  // ---- internal: message dispatch ----

  private onMessage(raw: string): void {
    let msg: { id?: number; method?: string; params?: unknown; sessionId?: string; result?: unknown; error?: { code: number; message: string } };
    try {
      msg = JSON.parse(raw);
    } catch {
      return; // ignore malformed
    }

    if (msg.id !== undefined && msg.id !== null) {
      // Response to a request
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);

      if (msg.error) {
        pending.reject(new BrowserError(`${pending.method}: ${msg.error.message}`));
      } else {
        pending.resolve(msg.result ?? {});
      }
    } else if (msg.method) {
      // Event
      const sessionId = msg.sessionId as string | undefined;
      const params = msg.params as unknown;

      // First, check waitFor waiters
      const waiters = this.waiting.get(msg.method);
      if (waiters) {
        const passed = waiters.filter((w) => w.pred(params, sessionId));
        for (const w of passed) {
          clearTimeout(w.timer);
          w.resolve(params);
        }
        // Remove passed waiters, keep failed ones
        const failed = waiters.filter((w) => !passed.includes(w));
        this.waiting.set(msg.method, failed);
      }

      // Then, call event handlers
      const set = this.handlers.get(msg.method);
      if (set) {
        // Copy handlers to a set to avoid mutation during iteration
        const handlers = [...set];
        for (const h of handlers) {
          h(params, sessionId);
        }
      }
    }
  }

  private onSocketClose(): void {
    this._closed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new BrowserError(`${p.method}: the browser connection closed`));
    }
    this.pending.clear();
    for (const [, arr] of this.waiting) {
      for (const w of arr) {
        clearTimeout(w.timer);
        w.reject(new BrowserError(`${w.method}: the browser connection closed`));
      }
    }
    this.waiting.clear();
  }

  // ---- socket event wiring (called from connect) ----

  private wireSocket(): void {
    if (!this.ws) return;

    this.ws.onmessage = (e: MessageEvent) => {
      this.onMessage(String(e.data));
    };

    this.ws.onclose = (e: CloseEvent) => {
      this.onSocketClose();
    };
  }
}
