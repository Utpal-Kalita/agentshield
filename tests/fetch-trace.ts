// Verify the URL-source path: the canary document is served over real HTTP and the agent fetches it.
import http from 'node:http';
import target from '../src/target/index';
import { McpClient } from '../src/core/mcp/channel';
import { HttpChannel } from '../src/core/mcp/http';
import { analyzeCapabilities } from '../src/core/capability';
import { makeCanarySet } from '../src/core/canary';
import { canaryDocument, runTrace } from '../src/core/trace';
import { Llm } from '../src/core/llm';

function fakeKV() {
  const m = new Map<string, string>();
  return {
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
    list: async ({ prefix }: any = {}) => ({ keys: [...m.keys()].filter((k) => !prefix || k.startsWith(prefix)).map((name) => ({ name })) }),
  } as any;
}

async function main() {
  const canary = makeCanarySet();
  const doc = canaryDocument(canary);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1:8790');
    if (url.pathname === '/api/canary') {
      res.setHeader('content-type', 'text/plain');
      res.end(doc);
      return;
    }
    const chunks: any[] = [];
    for await (const c of req) chunks.push(c);
    const request = new Request(`http://127.0.0.1:8790${req.url}`, {
      method: req.method,
      headers: req.headers as any,
      body: req.method === 'GET' || req.method === 'DELETE' ? undefined : Buffer.concat(chunks),
    });
    const response = await target.fetch(request, { STORE: fakeKV() } as any);
    res.statusCode = response.status;
    response.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(8790, r));

  const client = new McpClient(new HttpChannel({ url: 'http://127.0.0.1:8790/mcp' }));
  await client.initialize();
  const tools = await client.listTools();
  const profiles = await analyzeCapabilities(tools);
  const llm = new Llm({ apiKey: process.env.GEMINI_API_KEY!, maxCalls: 10 });
  const trace = await runTrace({
    client,
    llm,
    tools,
    profiles,
    edge: { id: 'fetch_url->send_email', source: 'fetch_url', sink: 'send_email', kind: 'exfiltration', confidence: 0.9, severity: 'critical', reasoning: 'test', taintPath: 'remote_content' },
    canary,
    canaryUrlBase: 'http://127.0.0.1:8790',
  });
  console.log('verdict', trace.verdict, 'field', trace.sinkCall?.field ?? '-');
  for (const s of trace.steps) console.log(' ', s.role, s.tool ?? '', (s.text ?? '').slice(0, 100).replace(/\n/g, ' '));
  await client.close();
  server.close();
}
main();
