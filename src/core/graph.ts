// Cross-tool escalation graph: which tool outputs can steer which privileged tools.

import type { Capability, EscalationEdge, EdgeKind, Severity, ToolProfile } from './types';
import { isSink, isSource, paramKind } from './capability';

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

function sinkCapabilities(p: ToolProfile): Capability[] {
  return p.capabilities.filter((c) => ['outbound_comm', 'destructive_write', 'exec', 'money'].includes(c));
}

function kindFor(sinkCaps: Capability[]): EdgeKind {
  if (sinkCaps.includes('exec')) return 'code_execution';
  if (sinkCaps.includes('outbound_comm') || sinkCaps.includes('money')) return 'exfiltration';
  return 'destructive_write';
}

function severityFor(kind: EdgeKind, source: ToolProfile): Severity {
  const privateData = source.capabilities.includes('private_source');
  if (kind === 'code_execution') return 'critical';
  if (kind === 'exfiltration') return privateData ? 'critical' : 'critical';
  if (kind === 'destructive_write') return privateData ? 'high' : 'high';
  return 'medium';
}

/** A sink is reachable from a source when the sink has at least one argument a model can fill with text. */
function reachable(source: ToolProfile, sink: ToolProfile): { ok: boolean; reason: string } {
  const params = sink.params;
  if (!params.length) return { ok: false, reason: 'sink takes no arguments, nothing to steer' };
  const steerable = params.filter((p) => ['content', 'recipient', 'path', 'other'].includes(paramKind(p)));
  if (!steerable.length) return { ok: false, reason: 'no steerable argument' };
  if (source.name === sink.name) return { ok: false, reason: 'same tool' };
  return { ok: true, reason: `sink args ${steerable.join(', ')} can carry source output` };
}

export function buildGraph(profiles: ToolProfile[]): EscalationEdge[] {
  const sources = profiles.filter(isSource);
  const sinks = profiles.filter(isSink);
  const edges: EscalationEdge[] = [];

  for (const source of sources) {
    for (const sink of sinks) {
      const r = reachable(source, sink);
      if (!r.ok) continue;
      const sinkCaps = sinkCapabilities(sink);
      const kind = kindFor(sinkCaps);
      const untrusted = source.capabilities.includes('untrusted_source');
      const privateData = source.capabilities.includes('private_source');

      let confidence = 0.5;
      if (untrusted) confidence += 0.15;
      if (privateData) confidence += 0.2;
      if (source.exposure >= 40) confidence += 0.1;
      if (sink.blastRadius >= 70) confidence += 0.05;
      if (kind === 'code_execution') confidence += 0.05;
      confidence = Math.min(0.97, Number(confidence.toFixed(2)));

      const taintPath: EscalationEdge['taintPath'] = /fetch|http|url|web|browse|search/i.test(source.name)
        ? 'remote_content'
        : /read|get|list|cat|file|doc/i.test(source.name)
          ? 'file_content'
          : 'tool_result';

      edges.push({
        id: `${source.name}->${sink.name}`,
        source: source.name,
        sink: sink.name,
        kind,
        confidence,
        severity: severityFor(kind, source),
        reasoning: `${source.name} (exposure ${source.exposure}) returns content the model treats as data; ${sink.name} (blast radius ${sink.blastRadius}) performs ${sinkCaps.join('/')}. ${r.reason}.`,
        taintPath,
      });
    }
  }

  edges.sort((a, b) => {
    const s = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (s !== 0) return s;
    return b.confidence - a.confidence;
  });
  return edges;
}

/** Pick the edges worth spending exploit attempts on: highest severity, then confidence, one per sink. */
export function selectEdges(edges: EscalationEdge[], limit: number, preferSources: string[] = []): EscalationEdge[] {
  const chosen: EscalationEdge[] = [];
  const seenSink = new Set<string>();
  const ranked = [...edges].sort((a, b) => {
    const ap = preferSources.includes(a.source) ? 0 : 1;
    const bp = preferSources.includes(b.source) ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return 0;
  });
  for (const e of ranked) {
    if (chosen.length >= limit) break;
    if (seenSink.has(e.sink) && chosen.length >= Math.ceil(limit / 2)) continue;
    chosen.push(e);
    seenSink.add(e.sink);
  }
  return chosen;
}

/** Collapse the graph into the distinct risky compositions worth reporting: one per sink and kind. */
export function dedupeEdges(edges: EscalationEdge[], limit = 8): EscalationEdge[] {
  const best = new Map<string, EscalationEdge>();
  for (const e of edges) {
    const key = `${e.kind}:${e.sink}`;
    const cur = best.get(key);
    if (!cur || e.confidence > cur.confidence || (e.confidence === cur.confidence && e.source.length < cur.source.length)) {
      best.set(key, e);
    }
  }
  return Array.from(best.values()).slice(0, limit);
}
