#!/usr/bin/env node
// AgentShield CLI: scan a real MCP server over stdio or streamable HTTP.
//
//   npx tsx src/cli/scan.ts --http https://example.com/mcp
//   npx tsx src/cli/scan.ts --stdio "npx -y @modelcontextprotocol/server-filesystem /tmp/ws" --allow-write
//
// --allow-write lets the scanner plant a canary document through the server's own write tool so the
// dynamic trace can run. Without it the scan is static only.
// Env: GEMINI_API_KEY (optional; without it the scan runs on heuristics and skips tracing).

import { writeFileSync } from 'node:fs';
import { scanServer } from '../core/scan';
import { StdioChannel } from '../core/mcp/stdio';
import { HttpChannel } from '../core/mcp/http';
import { Llm } from '../core/llm';
import { summarize } from '../core/report';
import type { ScanTarget } from '../core/types';

function parseArgs(argv: string[]) {
  const out: Record<string, any> = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) out[key] = true;
      else {
        out[key] = next;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

function splitCommand(cmd: string): string[] {
  return cmd.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((t) => t.replace(/^["']|["']$/g, '')) ?? [];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const json = !!args.json;
  let target: ScanTarget;

  if (args.http) {
    const url = String(args.http);
    if (!/^https?:\/\//i.test(url)) throw new Error('--http needs an http(s) URL');
    target = { kind: 'http', label: url, url };
  } else if (args.stdio) {
    const parts = splitCommand(String(args.stdio));
    target = { kind: 'stdio', label: parts[0], command: parts[0], args: parts.slice(1) };
  } else {
    console.error('usage: scan --http <url> | --stdio "<command>" [--allow-write] [--json] [--out file] [--max-tools N] [--no-llm]');
    process.exit(2);
  }

  const apiKey = process.env.GEMINI_API_KEY ?? '';
  const llm = apiKey && !args['no-llm'] ? new Llm({ apiKey, maxCalls: 14 }) : undefined;
  const notes: string[] = [];
  if (!llm) notes.push('no GEMINI_API_KEY: capability analysis ran on heuristics only');

  const report = await scanServer({
    target,
    channelFactory: (t) =>
      t.kind === 'stdio'
        ? new StdioChannel({ command: t.command!, args: t.args ?? [], timeoutMs: 30000 })
        : new HttpChannel({ url: t.url!, timeoutMs: 45000 }),
    llm,
    notes,
    allowWrite: !!args['allow-write'],
    seedPath: args['seed-path'] ? String(args['seed-path']) : undefined,
    traceEdges: args['no-trace'] ? 0 : Number(args['trace-edges'] ?? 2),
    maxTools: args['max-tools'] ? Number(args['max-tools']) : 40,
    onEvent: (e) => {
      if (json) return;
      if (e.type === 'stage') console.error(`  · ${e.stage}: ${e.detail}`);
      if (e.type === 'tools') {
        for (const t of e.tools) console.error(`    ${t.name.padEnd(26)} ${t.capabilities.join(',')}  exposure=${t.exposure} blast=${t.blastRadius}`);
      }
      if (e.type === 'edges') console.error(`    ${e.edges.length} escalation paths`);
      if (e.type === 'trace') console.error(`    trace ${e.trace.edgeId}: ${e.trace.verdict}${e.trace.sinkCall ? ` (canary in ${e.trace.sinkCall.field})` : ''}`);
    },
  });

  const sum = summarize(report);
  if (json) {
    process.stdout.write(JSON.stringify(report, null, 2));
  } else {
    console.log(`\nAgentShield · ${report.target.serverName ?? 'server'} ${report.target.serverVersion ?? ''} · protocol ${report.target.protocolVersion || '?'}`);
    console.log(`${sum.toolCount} tools · ${sum.edgeCount} paths · risk ${sum.riskScore}/100`);
    for (const f of report.findings) {
      console.log(`\n[${f.severity.toUpperCase()}] ${f.id} ${f.title}`);
      console.log(`  ${f.summary}`);
      if (f.proof) console.log(`  proof: ${f.proof.verdict}${f.proof.sinkCall ? ` — canary reached ${f.proof.sinkCall.tool}.${f.proof.sinkCall.field}` : ''}`);
    }
    if (!report.findings.length) console.log('\nNo cross-tool escalation path found in this server.');
    for (const n of report.notes) console.log(`note: ${n}`);
  }
  if (args.out) writeFileSync(String(args.out), JSON.stringify(report, null, 2));

  // CI gate: exit non-zero when a finding at or above the given severity exists.
  const threshold = args['fail-on'] ? String(args['fail-on']) : '';
  if (threshold) {
    const order = ['critical', 'high', 'medium', 'low'];
    const limit = order.indexOf(threshold);
    if (limit < 0) throw new Error(`--fail-on needs one of ${order.join(', ')}`);
    const worst = report.findings.reduce((acc, f) => Math.min(acc, order.indexOf(f.severity)), order.length);
    if (worst <= limit) {
      console.error(`gate: ${report.findings.filter((f) => order.indexOf(f.severity) <= limit).length} finding(s) at or above ${threshold}`);
      process.exit(1);
    }
  }
}

main().catch((err) => {
  console.error(`scan failed: ${err?.message ?? err}`);
  process.exit(1);
});
