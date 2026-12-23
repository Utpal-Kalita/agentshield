// Run the demo target as a real local HTTP MCP server and scan it with the engine.
import http from 'node:http';
import target from '../src/target/index';
import { scanServer } from '../src/core/scan';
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
  const env: any = { STORE: fakeKV() };
  const server = http.createServer(async (req, res) => {
    const chunks: any[] = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(`http://127.0.0.1:8788${req.url}`, {
      method: req.method,
      headers: req.headers as any,
      body: req.method === 'GET' || req.method === 'DELETE' ? undefined : body,
    });
    const response = await target.fetch(request, env);
    res.statusCode = response.status;
    response.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(8788, r));

  const llm = process.env.GEMINI_API_KEY ? new Llm({ apiKey: process.env.GEMINI_API_KEY, maxCalls: 16 }) : undefined;
  const report = await scanServer({
    target: { kind: 'http', label: 'local target', url: 'http://127.0.0.1:8788/mcp' },
    llm,
    allowWrite: true,
    canaryUrlBase: 'http://127.0.0.1:8788',
    traceEdges: 2,
    onEvent: (e) => {
      if (e.type === 'stage') console.log('·', e.stage, e.detail);
      if (e.type === 'trace') console.log('  trace', e.trace.edgeId, e.trace.verdict, e.trace.sinkCall?.field ?? '');
    },
  });
  console.log('\nserver', report.target.serverName, 'tools', report.tools.length, 'edges', report.edges.length, 'findings', report.findings.length);
  for (const f of report.findings) console.log(' ', f.severity.toUpperCase(), f.title, '| proof:', f.proof?.verdict ?? 'none');
  for (const t of report.traces) {
    console.log('\nTRACE', t.edgeId, t.verdict, 'chain', (t.chainHead ?? '').slice(0, 10));
    for (const s of t.steps) console.log('   ', s.role, s.tool ?? '', (s.text ?? '').slice(0, 90).replace(/\n/g, ' '));
  }
  const fs = await import('node:fs');
  fs.writeFileSync('scans/demo-report.json', JSON.stringify(report, null, 2));
  server.close();
}
main();
