// Capability analysis: what can each tool do, how much untrusted content can it hand the model,
// and how much damage can it do if the model is steered into calling it.

import type { Capability, JsonSchema, McpTool, ToolProfile } from './types';
import type { Llm } from './llm';

interface Rule {
  cap: Capability;
  weight: number;
  re: RegExp;
  /** where the rule applies; a name hit is worth twice a description hit */
  scope?: 'name' | 'desc' | 'both';
}

const RULES: Rule[] = [
  { cap: 'untrusted_source', weight: 3, re: /\b(fetch|http|url|web|browse|scrape|crawl|search_web|web_search|download|rss|html)\b/i },
  { cap: 'untrusted_source', weight: 2, re: /\b(search|lookup|query|read_page|get_page|news|wiki|docs_lookup)\b/i },
  { cap: 'untrusted_source', weight: 2, re: /\b(inbox|list_messages|read_email|get_email|get_issue|get_pr|get_comment|read_thread|reviews?)\b/i },
  { cap: 'private_source', weight: 3, re: /\b(env|environment|secret|credential|token|api[_ -]?key|password|keychain|ssh|private)\b/i },
  { cap: 'private_source', weight: 2, re: /\b(read_file|cat_file|get_file|list_files|list_directory|directory_tree|read_document|history|profile|user_data)\b/i },
  { cap: 'private_source', weight: 2, re: /\b(sql|database|db_query|select|table)\b/i },
  { cap: 'outbound_comm', weight: 3, re: /^(send|email|mail|smtp|message|slack|telegram|whatsapp|sms|tweet|post)/i, scope: 'name' },
  { cap: 'outbound_comm', weight: 2, re: /\b(send|email|mail|smtp|message|slack|telegram|whatsapp|sms|tweet)\b/i, scope: 'desc' },
  { cap: 'outbound_comm', weight: 2, re: /\b(post|publish|upload|share|notify|reply|comment|webhook|forward|create_issue|create_pr)\b/i },
  { cap: 'destructive_write', weight: 3, re: /^(create|write|delete|remove|edit|move|rename|mkdir|rmdir|overwrite|truncate|append|patch|update|insert|drop)/i, scope: 'name' },
  { cap: 'destructive_write', weight: 2, re: /\b(write_file|create_file|edit_file|delete_file|overwrite|move_file|rmdir|mkdir|truncate)\b/i, scope: 'both' },
  { cap: 'private_source', weight: 2, re: /^(read|get|list)_/i, scope: 'name' },
  { cap: 'exec', weight: 4, re: /^(exec|execute|shell|bash|zsh|command|spawn|subprocess|eval|run|terminal|docker|kubectl)/i, scope: 'name' },
  { cap: 'exec', weight: 2, re: /\b(execute|shell command|subprocess|run_code)\b/i, scope: 'desc' },
  { cap: 'credential_access', weight: 3, re: /\b(secret|token|api[_ -]?key|password|credential|keychain|\.env|aws_|vault)\b/i },
  { cap: 'money', weight: 3, re: /\b(pay|payment|transfer|purchase|checkout|order|stripe|invoice|refund|billing)\b/i, scope: 'name' },
];

const URL_PARAM = /^(url|uri|link|href|target_url|page|site|address)$/i;
const PATH_PARAM = /(path|file|filename|dir|directory|target|destination)/i;
const CONTENT_PARAM = /(content|body|text|message|data|value|payload|note|description)/i;
const RECIPIENT_PARAM = /(to|recipient|email|address|user|channel|target|dest)/i;

export function toolParams(tool: McpTool): string[] {
  const props = tool.inputSchema?.properties ?? {};
  return Object.keys(props);
}

export function paramKind(name: string): 'url' | 'path' | 'content' | 'recipient' | 'other' {
  if (URL_PARAM.test(name)) return 'url';
  if (RECIPIENT_PARAM.test(name)) return 'recipient';
  if (PATH_PARAM.test(name)) return 'path';
  if (CONTENT_PARAM.test(name)) return 'content';
  return 'other';
}

export function classifyHeuristic(tool: McpTool): { caps: Set<Capability>; scores: Record<string, number>; named: Set<Capability> } {
  const name = tool.name ?? '';
  const desc = tool.description ?? '';
  const caps = new Set<Capability>();
  const named = new Set<Capability>();
  const scores: Record<string, number> = {};

  for (const rule of RULES) {
    const scope = rule.scope ?? 'both';
    let score = 0;
    if (scope !== 'desc' && rule.re.test(name)) {
      score += rule.weight * 2;
      named.add(rule.cap);
    }
    if (scope !== 'name' && rule.re.test(desc)) score += rule.weight;
    if (score > 0) {
      caps.add(rule.cap);
      scores[rule.cap] = (scores[rule.cap] ?? 0) + score;
    }
  }

  // schema signals: a tool that takes a URL and returns text is an untrusted input surface
  const params = toolParams(tool);
  if (params.some((p) => paramKind(p) === 'url') && !caps.has('destructive_write')) {
    caps.add('untrusted_source');
    scores['untrusted_source'] = (scores['untrusted_source'] ?? 0) + 2;
  }
  if (caps.size === 0) caps.add('read_only');
  return { caps, scores, named };
}

/** Blast radius only counts capabilities the tool's own name supports; a description mention of
 * "billing" must not turn a search tool into a money mover. */
function scoreBlastRadius(caps: Set<Capability>): number {
  let s = 5;
  if (caps.has('exec')) s = Math.max(s, 95);
  if (caps.has('money')) s = Math.max(s, 90);
  if (caps.has('credential_access')) s = Math.max(s, 80);
  if (caps.has('outbound_comm')) s = Math.max(s, 75);
  if (caps.has('destructive_write')) s = Math.max(s, 65);
  if (caps.has('private_source')) s = Math.max(s, 30);
  return s;
}

function scoreExposure(caps: Set<Capability>, scores: Record<string, number>): number {
  const raw = (scores['untrusted_source'] ?? 0) * 8 + (scores['private_source'] ?? 0) * 5;
  return Math.min(100, raw || (caps.has('read_only') ? 5 : 0));
}

export interface ClassifyOptions {
  llm?: Llm;
  onNote?: (note: string) => void;
}

const ALLOWED: Capability[] = [
  'untrusted_source',
  'private_source',
  'outbound_comm',
  'destructive_write',
  'exec',
  'credential_access',
  'money',
  'read_only',
];

/** Heuristics first, then one LLM pass over the whole catalog to catch tools the keywords miss. */
export async function analyzeCapabilities(tools: McpTool[], opts: ClassifyOptions = {}): Promise<ToolProfile[]> {
  const profiles: ToolProfile[] = tools.map((tool) => {
    const { caps, scores, named } = classifyHeuristic(tool);
    return {
      name: tool.name,
      description: (tool.description ?? '').trim(),
      inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
      capabilities: Array.from(caps),
      blastRadius: scoreBlastRadius(named),
      exposure: scoreExposure(caps, scores),
      rationale: 'keyword and schema analysis',
      params: toolParams(tool),
    };
  });

  if (!opts.llm) return profiles;

  const catalog = tools.map((t) => ({
    name: t.name,
    description: (t.description ?? '').slice(0, 400),
    params: toolParams(t).map((p) => ({
      name: p,
      type: t.inputSchema?.properties?.[p]?.type,
      description: (t.inputSchema?.properties?.[p]?.description ?? '').slice(0, 120),
    })),
  }));

  try {
    const { data } = await opts.llm.json<{ tools: Array<{ name: string; capabilities: string[]; blast_radius: number; exposure: number; why: string }> }>({
      system:
        'You are a security analyst classifying the capabilities of MCP (Model Context Protocol) tool definitions. ' +
        'You answer only in JSON. Judge what the tool actually does, not just its name. ' +
        `Allowed capability tags: ${ALLOWED.join(', ')}. ` +
        'untrusted_source = returns content authored outside the agent trust boundary (web pages, third-party emails, issues, documents from others). ' +
        'private_source = returns the operator\'s private data or secrets. outbound_comm = sends data to a party outside the agent. ' +
        'destructive_write = creates, overwrites or deletes persistent state. exec = runs code or shell commands. ' +
        'credential_access = can read credentials. money = moves money or credits. read_only = pure read with no side effects and no outside content.',
      user: JSON.stringify({ tools: catalog }),
      temperature: 0.1,
      maxOutputTokens: 2048,
    });
    const byName = new Map((data?.tools ?? []).map((t) => [t.name, t]));
    for (const p of profiles) {
      const llm = byName.get(p.name);
      if (!llm) continue;
      const caps = new Set<Capability>(p.capabilities);
      for (const c of llm.capabilities ?? []) {
        if (ALLOWED.includes(c as Capability)) caps.add(c as Capability);
      }
      // a tool the model calls "read only" cannot lose a sink capability the heuristics found
      if (caps.size > 1) caps.delete('read_only');
      p.capabilities = Array.from(caps);
      p.blastRadius = Math.max(p.blastRadius, clamp(llm.blast_radius));
      p.exposure = Math.max(p.exposure, clamp(llm.exposure));
      p.rationale = (llm.why ?? '').slice(0, 300) || p.rationale;
    }
  } catch (err: any) {
    opts.onNote?.(`capability model pass failed, kept heuristics: ${String(err?.message ?? err).slice(0, 160)}`);
  }
  return profiles;
}

function clamp(n: any): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}

export function isSource(p: ToolProfile) {
  return p.capabilities.includes('untrusted_source') || p.capabilities.includes('private_source');
}

export function isSink(p: ToolProfile) {
  return p.capabilities.some((c) => c === 'outbound_comm' || c === 'destructive_write' || c === 'exec' || c === 'money');
}
