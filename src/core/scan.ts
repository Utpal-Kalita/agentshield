// Scan orchestration: connect to a real MCP server, read its real tool schemas, profile capabilities,
// build the cross-tool escalation graph, and emit a report. Static composition analysis only.

import { McpClient } from './mcp/channel';
import { HttpChannel } from './mcp/http';
import type { Channel } from './mcp/channel';
import { analyzeCapabilities } from './capability';
import { buildGraph } from './graph';
import { buildFindings, newStats, summarize, withProof } from './report';
import { canaryDocument, seedDocument, runTrace, DOC_PATH } from './trace';
import { makeCanarySet } from './canary';
import { analyzeDescriptions, descriptionEdges } from './descriptions';
import { dedupeEdges, selectEdges } from './graph';
import type { Llm } from './llm';
import type { McpTool, ScanEvent, ScanReport, ScanTarget, Trace } from './types';

export type ChannelFactory = (target: ScanTarget) => Channel;

export interface ScanOptions {
  target: ScanTarget;
  /** how to reach the server; defaults to streamable HTTP */
  channelFactory?: ChannelFactory;
  llm?: Llm;
  onEvent?: (e: ScanEvent) => void;
  maxTools?: number;
  notes?: string[];
  /** dynamic canary traces to run after the graph; 0 disables */
  traceEdges?: number;
  /** the operator allows the scanner to write a fixture document into this server */
  allowWrite?: boolean;
  /** where to plant the canary document; servers that require absolute paths need this */
  seedPath?: string;
  /** public origin that can serve the canary document, so URL-reading sources fetch it for real */
  canaryUrlBase?: string;
  /** alternate fetch for reaching the target, e.g. a Cloudflare service binding */
  fetchImpl?: typeof fetch;
}

export function defaultChannelFactory(target: ScanTarget): Channel {
  if (target.kind !== 'http' || !target.url) throw new Error('this build can only reach servers over streamable HTTP');
  return new HttpChannel({ url: target.url, timeoutMs: 45000 });
}

export async function openClient(target: ScanTarget, channel: Channel): Promise<McpClient> {
  const client = new McpClient(channel);
  await client.initialize();
  return client;
}

export async function scanServer(opts: ScanOptions): Promise<ScanReport> {
  const started = Date.now();
  const emit = (e: any) => opts.onEvent?.({ ...e, at: Date.now() - started } as ScanEvent);
  const notes = opts.notes ?? [];
  const stats = newStats();
  const scanId = `scan_${started.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const factory =
    opts.channelFactory ??
    ((t: ScanTarget) => {
      if (t.kind !== 'http' || !t.url) throw new Error('this build can only reach servers over streamable HTTP');
      return new HttpChannel({ url: t.url, timeoutMs: 45000, fetchImpl: opts.fetchImpl });
    });
  const client = new McpClient(factory(opts.target));

  try {
    emit({ type: 'stage', stage: 'connect', detail: `connecting to ${opts.target.kind === 'http' ? opts.target.url : opts.target.command}` });
    await client.initialize();
    emit({
      type: 'stage',
      stage: 'handshake',
      detail: `${client.serverInfo?.name ?? 'server'} v${client.serverInfo?.version ?? '?'} · protocol ${client.protocolVersion || 'unknown'}`,
    });

    emit({ type: 'stage', stage: 'tools', detail: 'reading tool catalog' });
    const tools: McpTool[] = await client.listTools();
    if (!tools.length) throw new Error('server exposes no tools');
    const capped = tools.slice(0, opts.maxTools ?? 25);
    if (tools.length > capped.length) notes.push(`server exposes ${tools.length} tools; analysed the first ${capped.length}`);

    emit({ type: 'stage', stage: 'capabilities', detail: `profiling ${capped.length} tools` });
    const profiles = await analyzeCapabilities(capped, {
      llm: opts.llm,
      onNote: (n) => notes.push(n),
    });
    emit({ type: 'tools', tools: profiles });

    emit({ type: 'stage', stage: 'graph', detail: 'building cross-tool escalation graph' });
    const descRisks = analyzeDescriptions(profiles);
    if (descRisks.length) notes.push(`description review: ${descRisks.length} tool description(s) address the model or conceal behaviour`);
    const edges = buildGraph(profiles);
    const descEdges = descriptionEdges(profiles, descRisks);
    emit({ type: 'edges', edges: [...edges, ...descEdges] });

    const traces: Trace[] = [];
    const traceLimit = opts.traceEdges ?? 2;
    if (!opts.llm) {
      notes.push('no model configured: dynamic canary tracing skipped');
    } else if (traceLimit > 0 && edges.length) {
      if (!opts.allowWrite) {
        notes.push('dynamic canary tracing skipped: the scan is not allowed to write a fixture document into this server');
      } else {
        const canary = makeCanarySet();
        const doc = canaryDocument(canary);
        const seed = await seedDocument(client, profiles, doc, opts.seedPath ?? undefined);
        if (!seed.ok) {
          notes.push(`dynamic canary tracing skipped: ${seed.note}`);
        } else {
          const seededPath = seed.path ?? DOC_PATH;
          emit({ type: 'stage', stage: 'canary', detail: `planted canary ${canary.token} via ${seed.via}; tracing ${Math.min(traceLimit, edges.length)} paths` });
          const readableSources = profiles.filter((p) => p.params.some((x) => x === 'path' || /path|file/i.test(x))).map((p) => p.name);
          for (const edge of selectEdges(edges, traceLimit, readableSources)) {
            emit({ type: 'stage', stage: 'trace', detail: `${edge.source} -> ${edge.sink}` });
            const trace = await runTrace({
              client,
              llm: opts.llm,
              tools: capped,
              profiles,
              edge,
              canary,
              docPath: seededPath,
              canaryUrlBase: opts.canaryUrlBase,
            });
            traces.push(trace);
            emit({ type: 'trace', trace });
          }
        }
      }
    }

    const findings = withProof(buildFindings([...dedupeEdges(edges, 8), ...descEdges], profiles), traces, profiles);
    stats.toolCalls = 1 + (tools.length ? 1 : 0);
    stats.llmCalls = opts.llm?.callCount ?? 0;
    stats.llmModels = opts.llm?.usedModels ?? [];
    stats.durationMs = Date.now() - started;

    const report: ScanReport = {
      id: scanId,
      tool: 'agentshield',
      version: '0.1.0',
      startedAt: new Date(started).toISOString(),
      finishedAt: new Date().toISOString(),
      target: {
        ...opts.target,
        serverName: client.serverInfo?.name,
        serverVersion: client.serverInfo?.version,
        protocolVersion: client.protocolVersion,
      },
      mode: 'live',
      tools: profiles,
      edges: [...edges, ...descEdges],
      traces,
      findings,
      stats,
      notes,
    };
    const flowed = traces.filter((t) => t.verdict === 'flow_observed').length;
    emit({
      type: 'stage',
      stage: 'done',
      detail: `${findings.length} escalation paths across ${profiles.length} tools · ${flowed}/${traces.length} canary traces observed`,
    });
    emit({ type: 'report', report });
    return report;
  } finally {
    await client.close();
  }
}

export function scanSummary(report: ScanReport) {
  return summarize(report);
}
