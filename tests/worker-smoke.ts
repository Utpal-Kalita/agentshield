// Smoke test the Worker entry in Node against a real remote MCP endpoint.
import worker from '../src/worker/index';

async function main() {
  const url = process.argv[2] ?? 'https://mcp.deepwiki.com/mcp';
  const req = new Request('https://app.local/api/scan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, allowWrite: false, traceEdges: 0 }),
  });
  const env: any = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    ASSETS: { fetch: async () => new Response('asset') },
  };
  const res = await worker.fetch(req, env);
  console.log('status', res.status, res.headers.get('content-type'));
  const text = await res.text();
  for (const frame of text.split('\n\n')) {
    const line = frame.split('\n').find((l) => l.startsWith('data:'));
    if (!line) continue;
    const ev = JSON.parse(line.slice(5));
    if (ev.type === 'report') {
      const r = ev.report;
      console.log('REPORT', r.target.serverName, r.target.protocolVersion, 'tools', r.tools.length, 'edges', r.edges.length, 'findings', r.findings.length);
      for (const f of r.findings.slice(0, 4)) console.log(' ', f.severity, f.title);
    } else if (ev.type === 'error') console.log('ERROR', ev.message);
    else if (ev.type === 'stage') console.log('stage', ev.stage, ev.detail);
  }
}
main();
