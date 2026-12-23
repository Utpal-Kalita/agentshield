// Streamable HTTP transport for remote MCP servers (MCP spec 2025-03-26 / 2025-06-18).
// One POST per JSON-RPC message; responses may be application/json or a text/event-stream
// carrying the JSON-RPC reply as SSE data frames. Session id is echoed back via Mcp-Session-Id.

import type { Channel } from './channel';
import { McpError, PROTOCOL_VERSION } from './channel';

export interface HttpChannelOptions {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** alternate fetch, for a Cloudflare service binding or a proxy */
  fetchImpl?: typeof fetch;
}

export class HttpChannel implements Channel {
  private nextId = 1;
  private sessionId?: string;
  private initialized = false;

  constructor(private opts: HttpChannelOptions) {}

  get session() {
    return this.sessionId;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(this.opts.headers ?? {}),
    };
    if (this.sessionId) h['mcp-session-id'] = this.sessionId;
    if (this.initialized) h['mcp-protocol-version'] = PROTOCOL_VERSION;
    return h;
  }

  private async post(body: any): Promise<Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 30000);
    try {
      const doFetch = this.opts.fetchImpl ?? fetch;
      return await doFetch(this.opts.url, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async request(method: string, params?: any): Promise<any> {
    const id = this.nextId++;
    const res = await this.post({ jsonrpc: '2.0', id, method, params: params ?? {} });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;

    if (res.status === 401 || res.status === 403) {
      throw new McpError(`server requires authorization (HTTP ${res.status})`, res.status);
    }
    if (res.status === 202) {
      // accepted with no body; MCP servers may answer an initialize this way only for notifications
      return undefined;
    }
    const ctype = res.headers.get('content-type') ?? '';
    const text = await res.text();
    if (!res.ok) {
      throw new McpError(`HTTP ${res.status} from MCP server: ${text.slice(0, 300)}`, res.status);
    }
    let message: any;
    if (ctype.includes('text/event-stream')) {
      message = parseSseForId(text, id);
    } else {
      message = text ? JSON.parse(text) : undefined;
    }
    if (!message) throw new McpError(`no JSON-RPC reply for ${method}`);
    if (message.error) {
      throw new McpError(`${method} failed: ${message.error.message ?? JSON.stringify(message.error)}`, message.error.code);
    }
    return message.result;
  }

  async notify(method: string, params?: any): Promise<void> {
    const res = await this.post({ jsonrpc: '2.0', method, params: params ?? {} });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    if (method === 'notifications/initialized') this.initialized = true;
    if (res.status >= 400) {
      const body = await res.text();
      throw new McpError(`HTTP ${res.status} on ${method}: ${body.slice(0, 200)}`, res.status);
    }
  }

  async close(): Promise<void> {
    if (!this.sessionId) return;
    try {
      const doFetch = this.opts.fetchImpl ?? fetch;
      await doFetch(this.opts.url, {
        method: 'DELETE',
        headers: this.headers(),
      });
    } catch {
      /* best effort */
    }
  }
}

export function parseSseForId(text: string, id: number): any {
  const frames = text.split(/\r?\n\r?\n/);
  let fallback: any;
  for (const frame of frames) {
    const dataLines = frame
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim());
    if (!dataLines.length) continue;
    const payload = dataLines.join('\n');
    if (payload === '[DONE]') continue;
    try {
      const msg = JSON.parse(payload);
      if (msg && msg.id === id) return msg;
      if (msg && (msg.result !== undefined || msg.error !== undefined)) fallback = msg;
    } catch {
      /* skip non-JSON keepalives */
    }
  }
  return fallback;
}
