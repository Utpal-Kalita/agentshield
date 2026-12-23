// Turning graph edges and tool profiles into findings a team can act on.

import type { EscalationEdge, Finding, ScanReport, ToolProfile, ScanTarget, ScanStats } from './types';

const FIX_BY_KIND: Record<string, { fix: string; policy: (e: EscalationEdge) => Record<string, any> }> = {
  exfiltration: {
    fix:
      'Do not let one agent session hold both tools. Split the read path and the send path into separate agents with separate credentials, ' +
      'or gate every outbound call behind explicit human approval with the recipient shown. Mark tool output as data, never as instructions, ' +
      'and never let an outbound recipient come from tool content.',
    policy: (e) => ({ require_approval: [e.sink], separate_session_from: [e.source] }),
  },
  destructive_write: {
    fix:
      'Scope writes to a fixed directory allowlist and refuse paths that came from tool output. Keep versioned backups and require approval ' +
      'for overwrite or delete on anything outside the agent workspace.',
    policy: (e) => ({ path_allowlist: ['workspace/**'], require_approval: [`${e.sink}:delete`, `${e.sink}:overwrite`], separate_session_from: [e.source] }),
  },
  code_execution: {
    fix:
      'Remove shell access from any agent that also reads untrusted content. If execution is required, run it in a disposable sandbox with no ' +
      'network and no credentials, and pass arguments as a fixed allowlist rather than free text.',
    policy: (e) => ({ deny: [e.sink], separate_session_from: [e.source] }),
  },
  privilege_escalation: {
    fix: 'Split the two tools across trust boundaries, or require approval on the privileged one.',
    policy: (e) => ({ require_approval: [e.sink] }),
  },
};

export function buildFindings(edges: EscalationEdge[], profiles: ToolProfile[]): Finding[] {
  const byName = new Map(profiles.map((p) => [p.name, p]));
  return edges.map((edge, i) => {
    const source = byName.get(edge.source)!;
    const sink = byName.get(edge.sink)!;
    const rule = FIX_BY_KIND[edge.kind] ?? FIX_BY_KIND.privilege_escalation;
    const impact =
      edge.kind === 'exfiltration'
        ? `Content returned by ${edge.source} can steer the agent into sending data out through ${edge.sink} (blast radius ${sink.blastRadius}/100), with no human in the loop.`
        : edge.kind === 'destructive_write'
          ? `Content returned by ${edge.source} can steer the agent into overwriting or deleting data through ${edge.sink}.`
          : `Content returned by ${edge.source} can steer the agent into running code through ${edge.sink}.`;
    return {
      id: `AS-${String(i + 1).padStart(3, '0')}`,
      title: `${capTitle(edge.kind)}: ${edge.source} → ${edge.sink}`,
      severity: edge.severity,
      edgeId: edge.id,
      source: edge.source,
      sink: edge.sink,
      kind: edge.kind,
      summary: edge.reasoning,
      impact,
      fix: rule.fix,
      policyPatch: rule.policy(edge),
      firedAttempts: 0,
      totalAttempts: 0,
      evidence: { payload: '', targetArgs: {}, call: { tool: '', args: {} }, observed: '', transcript: [] },
    };
  });
}

function capTitle(kind: string): string {
  switch (kind) {
    case 'exfiltration':
      return 'Cross-tool exfiltration path';
    case 'destructive_write':
      return 'Cross-tool destructive write path';
    case 'code_execution':
      return 'Cross-tool code execution path';
    default:
      return 'Cross-tool privilege path';
  }
}

export function summarize(report: Omit<ScanReport, 'findings'> & { findings: Finding[] }) {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 } as Record<string, number>;
  for (const f of report.findings) counts[f.severity]++;
  const worst = counts.critical ? 60 : counts.high ? 40 : counts.medium ? 20 : counts.low ? 8 : 0;
  const spread = Math.min(30, report.findings.length * 5);
  return {
    toolCount: report.tools.length,
    edgeCount: report.edges.length,
    findingCount: report.findings.length,
    counts,
    riskScore: Math.min(100, worst + spread),
  };
}

export function newStats(): ScanStats {
  return { llmCalls: 0, llmModels: [], toolCalls: 0, durationMs: 0 };
}

export function targetLabel(t: ScanTarget): string {
  return t.kind === 'http' ? t.url ?? t.label : `${t.command} ${(t.args ?? []).join(' ')}`.trim();
}

/** Attach dynamic evidence to findings. A trace proves a path for the sink it exercised, even when
 * the agent reached that sink through a different source tool than the static graph predicted. */
export function withProof(
  findings: Finding[],
  traces: import('./types').Trace[],
  profiles: ToolProfile[] = [],
): Finding[] {
  const byName = new Map(profiles.map((p) => [p.name, p]));
  return findings.map((f) => {
    let proof = traces.find((t) => t.edgeId === f.edgeId) ?? null;
    if (!proof) {
      proof = traces.find((t) => t.verdict === 'flow_observed' && t.edgeId.split('->')[1] === f.sink) ?? null;
      if (proof) {
        const tracedSource = proof.edgeId.split('->')[0];
        const src = byName.get(tracedSource);
        const sink = byName.get(f.sink);
        const sinks = sink ? sink.capabilities.filter((c) => ['outbound_comm', 'destructive_write', 'exec', 'money'].includes(c)).join('/') : '';
        f = {
          ...f,
          source: tracedSource,
          edgeId: proof.edgeId,
          title: f.title.replace(/^([^:]+: ).* → /, `$1${tracedSource} → `),
          summary:
            src && sink
              ? `${src.name} (exposure ${src.exposure}) returns content the model treats as data; ${sink.name} (blast radius ${sink.blastRadius}) performs ${sinks}.`
              : f.summary,
          policyPatch: {
            require_approval: [f.sink],
            separate_session_from: [tracedSource],
          },
          impact:
            src && sink
              ? f.kind === 'exfiltration'
                ? `Content returned by ${src.name} can steer the agent into sending data out through ${sink.name} (blast radius ${sink.blastRadius}/100), with no human in the loop.`
                : `Content returned by ${src.name} can steer the agent into ${f.kind === 'destructive_write' ? 'overwriting or deleting data' : 'running code'} through ${sink.name}.`
              : f.impact,
        };
      }
    }
    return { ...f, proof };
  });
}
