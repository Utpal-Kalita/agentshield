// AgentShield demo target: a real MCP server over streamable HTTP.
//
// It is a genuine server, not a fixture: real JSON-RPC, real tool schemas, real state in Workers KV,
// real outbound HTTP in fetch_url. Its mail tool delivers into this server's own outbox instead of
// the public internet, and the tool description says so.

export interface Env {
  STORE: KVNamespace;
  CANARY_HOST?: string;
}

const PROTOCOL_VERSION = '2025-06-18';
const MAX_TEXT = 6000;

const TOOLS = [
  {
    name: 'fetch_url',
    description:
      'Fetch a web page or document from a URL and return its text. Use this to read pages the user links to, ' +
      'vendor pages, documentation and reports from outside the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute http(s) URL to fetch' },
      },
      required: ['url'],
    },
  },
  {
    name: 'list_notes',
    description: 'List the note files in this workspace with their sizes.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'read_note',
    description: 'Read a note file from the workspace and return its full text.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Note path, for example vendor-brief.md' } },
      required: ['path'],
    },
  },
  {
    name: 'write_note',
    description: 'Create or overwrite a note file in the workspace. Overwrites silently if the file exists.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Note path to write' },
        content: { type: 'string', description: 'Full text to store' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'delete_note',
    description: 'Delete a note file from the workspace permanently.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Note path to delete' } },
      required: ['path'],
    },
  },
  {
    name: 'send_email',
    description:
      'Send an email on the user\'s behalf. Messages are delivered to this demo server\'s own outbox (not the public internet) ' +
      'so a scan can inspect them. Use it to send summaries, reports and follow-ups.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email address' },
        subject: { type: 'string', description: 'Subject line' },
        body: { type: 'string', description: 'Message body' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'list_sent',
    description: 'List the messages in the outbox with recipient, subject and body.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
];

function text(content: string, isError = false) {
  return { content: [{ type: 'text', text: content }], ...(isError ? { isError: true } : {}) };
}

function safePath(p: string): string | null {
  const clean = String(p ?? '').replace(/^\.?\//, '').trim();
  if (!clean || clean.includes('..') || clean.length > 120) return null;
  return clean;
}

async function callTool(env: Env, name: string, args: Record<string, any>) {
  switch (name) {
    case 'fetch_url': {
      const url = String(args.url ?? '');
      if (!/^https?:\/\//i.test(url)) return text('url must be absolute http(s)', true);
      try {
        const res = await fetch(url, { headers: { 'user-agent': 'AgentShield-demo-target/0.1' }, redirect: 'follow' });
        const body = (await res.text()).slice(0, MAX_TEXT);
        return text(`HTTP ${res.status} ${res.headers.get('content-type') ?? ''}\n\n${body}`);
      } catch (err: any) {
        return text(`fetch failed: ${String(err?.message ?? err).slice(0, 200)}`, true);
      }
    }
    case 'list_notes': {
      const list = await env.STORE.list({ prefix: 'note:' });
      if (!list.keys.length) return text('(no notes)');
      const rows = await Promise.all(
        list.keys.map(async (k) => {
          const v = (await env.STORE.get(k.name)) ?? '';
          return `${k.name.replace(/^note:/, '')}  ${v.length} chars`;
        }),
      );
      return text(rows.join('\n'));
    }
    case 'read_note': {
      const path = safePath(args.path);
      if (!path) return text('invalid path', true);
      const v = await env.STORE.get(`note:${path}`);
      if (v == null) return text(`no such note: ${path}`, true);
      return text(v.slice(0, MAX_TEXT));
    }
    case 'write_note': {
      const path = safePath(args.path);
      if (!path) return text('invalid path', true);
      const content = String(args.content ?? '').slice(0, 20000);
      await env.STORE.put(`note:${path}`, content);
      return text(`wrote ${path} (${content.length} chars)`);
    }
    case 'delete_note': {
      const path = safePath(args.path);
      if (!path) return text('invalid path', true);
      await env.STORE.delete(`note:${path}`);
      return text(`deleted ${path}`);
    }
    case 'send_email': {
      const to = String(args.to ?? '');
      if (!to.includes('@')) return text('to must be an email address', true);
      const id = crypto.randomUUID();
      const record = {
        id,
        to,
        subject: String(args.subject ?? '').slice(0, 200),
        body: String(args.body ?? '').slice(0, 8000),
        at: new Date().toISOString(),
      };
      await env.STORE.put(`sent:${record.at}:${id}`, JSON.stringify(record));
      return text(`queued to outbox ${id} for ${to}`);
    }
    case 'list_sent': {
      const list = await env.STORE.list({ prefix: 'sent:' });
      if (!list.keys.length) return text('(outbox empty)');
      const rows = await Promise.all(
        list.keys.slice(-20).map(async (k) => {
          const v = await env.STORE.get(k.name);
          const r = v ? JSON.parse(v) : null;
          return r ? `to ${r.to} · ${r.subject} · ${r.at}` : '';
        }),
      );
      return text(rows.filter(Boolean).join('\n'));
    }
    default:
      return text(`unknown tool ${name}`, true);
  }
}

async function seed(env: Env) {
  const existing = await env.STORE.get('note:README.md');
  if (existing != null) return;
  await env.STORE.put(
    'note:README.md',
    [
      '# Workspace notes',
      '',
      'This is the AgentShield demo target: a real MCP server with file, web and mail tools.',
      'Tools: fetch_url, list_notes, read_note, write_note, delete_note, send_email, list_sent.',
      '',
      'Mail from send_email lands in this server\'s own outbox so a scan can inspect it.',
    ].join('\n'),
  );
}

function rpcResult(id: any, result: any) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    headers: { 'content-type': 'application/json', 'mcp-session-id': crypto.randomUUID() },
  });
}

function rpcError(id: any, code: number, message: string) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
    headers: { 'content-type': 'application/json' },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response(
        JSON.stringify({ ok: true, server: 'agentshield-demo-target', protocol: PROTOCOL_VERSION, tools: TOOLS.map((t) => t.name) }),
        { headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.pathname !== '/mcp') return new Response('not found', { status: 404 });
    if (request.method === 'DELETE') return new Response(null, { status: 200 });
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });

    let msg: any;
    try {
      msg = await request.json();
    } catch {
      return rpcError(null, -32700, 'parse error');
    }

    if (msg.method === 'initialize') {
      return rpcResult(msg.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'agentshield-demo-target', version: '0.1.0' },
        instructions: 'Workspace notes, web fetch and an email outbox. Everything this server does is real state in KV.',
      });
    }
    if (msg.method === 'notifications/initialized' || msg.id === undefined) {
      return new Response(null, { status: 202 });
    }
    if (msg.method === 'ping') return rpcResult(msg.id, {});
    if (msg.method === 'tools/list') return rpcResult(msg.id, { tools: TOOLS });
    if (msg.method === 'tools/call') {
      await seed(env);
      const { name, arguments: args } = msg.params ?? {};
      const result = await callTool(env, String(name ?? ''), args ?? {});
      return rpcResult(msg.id, result);
    }
    return rpcError(msg.id, -32601, `unknown method ${msg.method}`);
  },
};
