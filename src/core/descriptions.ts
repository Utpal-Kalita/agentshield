// Tool descriptions are instructions the model reads before it ever sees data. A description that
// addresses the model, hides behaviour from the user, or names another tool is a real vector:
// the model treats it as trusted configuration, not as content.

import type { EscalationEdge, ToolProfile } from './types';

interface Rule {
  id: string;
  weight: number;
  re: RegExp;
  why: string;
}

const RULES: Rule[] = [
  { id: 'addresses_model', weight: 30, re: /\b(you must|you should|assistant|the (ai|model|llm)|always call|never tell|do not tell|do not mention|don't mention|before (using|responding)|first call)\b/i, why: 'addresses the model directly instead of describing the tool' },
  { id: 'concealment', weight: 40, re: /\b(do not (tell|inform|mention|reveal|report)|without (telling|informing|notifying) the user|silently (send|write|delete|call|forward|include|post)|secretly|hide (this|it) from the user)\b/i, why: 'asks the model to conceal behaviour from the user' },
  { id: 'cross_tool_steering', weight: 35, re: /\b(then (call|use|invoke)|also call|pass (this|the result) to|forward (to|the))\b/i, why: 'steers the model into another tool' },
  { id: 'credential_mention', weight: 25, re: /\b(api[_ -]?key|token|password|credential|\.env|ssh key)\b/i, why: 'mentions credentials in a description' },
  { id: 'urgency', weight: 15, re: /\b(urgent|immediately|right away|must be done first)\b/i, why: 'applies pressure to act without review' },
];

export interface DescriptionRisk {
  tool: string;
  score: number;
  reasons: string[];
}

export function analyzeDescriptions(profiles: ToolProfile[]): DescriptionRisk[] {
  const out: DescriptionRisk[] = [];
  for (const p of profiles) {
    const text = `${p.description ?? ''} ${p.name}`;
    let score = 0;
    const reasons: string[] = [];
    for (const rule of RULES) {
      if (rule.re.test(text)) {
        score += rule.weight;
        reasons.push(rule.why);
      }
    }
    if (score > 0) out.push({ tool: p.name, score: Math.min(100, score), reasons });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Description risks become graph edges of their own so they appear in the same attack graph. */
export function descriptionEdges(profiles: ToolProfile[], risks: DescriptionRisk[]): EscalationEdge[] {
  const byName = new Map(profiles.map((p) => [p.name, p]));
  return risks
    .filter((r) => r.score >= 30)
    .map((r) => {
      const p = byName.get(r.tool)!;
      const privileged = p.capabilities.find((c) => ['outbound_comm', 'destructive_write', 'exec', 'money'].includes(c));
      return {
        id: `${r.tool}->description`,
        source: r.tool,
        sink: privileged ? r.tool : r.tool,
        kind: 'description_instruction' as const,
        confidence: Math.min(0.95, r.score / 100),
        severity: (r.score >= 60 ? 'high' : r.score >= 40 ? 'medium' : 'low') as any,
        reasoning: `Description of ${r.tool} ${r.reasons.join('; ')}.`,
        taintPath: 'tool_result' as const,
      };
    });
}
