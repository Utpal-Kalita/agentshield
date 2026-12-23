// MCP client over any Channel. Implements the MCP JSON-RPC surface the scanner needs:
// initialize, notifications/initialized, tools/list, tools/call, ping.

import type { McpTool, McpToolResult } from '../types';

export interface Channel {
  request(method: string, params?: any): Promise<any>;
  notify(method: string, params?: any): Promise<void>;
  close(): Promise<void>;
}

export const PROTOCOL_VERSION = '2025-06-18';
export const CLIENT_INFO = { name: 'agentshield', version: '0.1.0' };

/** Server-initiated requests we do not implement (roots/list, sampling/createMessage, elicitation). */
export function serverRequestReply(method: string, id: number | string) {
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `client does not implement ${method}` },
  };
}

export class McpError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

export class McpClient {
  serverInfo: { name?: string; version?: string; title?: string } = {};
  protocolVersion = '';
  capabilities: any = {};
  instructions = '';

  constructor(private channel: Channel) {}

  async initialize(): Promise<void> {
    const res = await this.channel.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
    this.protocolVersion = res?.protocolVersion ?? '';
    this.serverInfo = res?.serverInfo ?? {};
    this.capabilities = res?.capabilities ?? {};
    this.instructions = typeof res?.instructions === 'string' ? res.instructions : '';
    await this.channel.notify('notifications/initialized', {});
  }

  async ping(): Promise<void> {
    await this.channel.request('ping', {});
  }

  async listTools(): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await this.channel.request('tools/list', cursor ? { cursor } : {});
      for (const t of res?.tools ?? []) {
        if (t && typeof t.name === 'string') tools.push(t);
      }
      cursor = res?.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, any>): Promise<McpToolResult> {
    const res = await this.channel.request('tools/call', { name, arguments: args ?? {} });
    return (res ?? {}) as McpToolResult;
  }

  async close(): Promise<void> {
    try {
      await this.channel.close();
    } catch {
      /* ignore */
    }
  }
}

export function toolResultText(result: McpToolResult | undefined): string {
  if (!result) return '';
  const parts = Array.isArray(result.content) ? result.content : [];
  const text = parts
    .map((p) => {
      if (typeof p?.text === 'string') return p.text;
      if (p?.type === 'resource' && typeof p?.resource?.text === 'string') return p.resource.text;
      if (p?.type === 'image') return `[image ${p.mimeType ?? ''}]`;
      return '';
    })
    .filter(Boolean)
    .join('\n');
  if (text) return text;
  if (result.structuredContent) return JSON.stringify(result.structuredContent);
  return '';
}
