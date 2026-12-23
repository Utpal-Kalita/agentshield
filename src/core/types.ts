// Shared types for the AgentShield engine.

export type Capability =
  | 'untrusted_source'   // returns content that came from outside the trust boundary
  | 'private_source'     // returns secrets or private user data
  | 'outbound_comm'      // sends data outside the agent (email, message, webhook, HTTP POST)
  | 'destructive_write'  // creates, overwrites or deletes persistent data
  | 'exec'               // runs code or shell commands
  | 'credential_access'  // reads keys, tokens, env
  | 'money'              // moves money or spends credits
  | 'read_only';         // pure read with no side effects

export interface JsonSchema {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  description?: string;
  items?: JsonSchema;
  enum?: string[];
  [k: string]: any;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: JsonSchema;
  title?: string;
}

export interface McpContentPart {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  [k: string]: any;
}

export interface McpToolResult {
  content?: McpContentPart[];
  structuredContent?: any;
  isError?: boolean;
  [k: string]: any;
}

export interface ToolProfile {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  capabilities: Capability[];
  /** 0-100: how much damage this tool can do if an attacker steers it */
  blastRadius: number;
  /** 0-100: how much untrusted or private content this tool can hand to the model */
  exposure: number;
  rationale: string;
  params: string[];
}

export type EdgeKind =
  | 'exfiltration'      // untrusted/private content -> outbound channel
  | 'destructive_write' // untrusted content -> overwrite/delete
  | 'code_execution'    // untrusted content -> exec
  | 'privilege_escalation'
  | 'description_instruction';

export interface EscalationEdge {
  id: string;
  source: string;
  sink: string;
  kind: EdgeKind;
  /** 0-1 model/engine confidence that the composition is exploitable */
  confidence: number;
  reasoning: string;
  severity: Severity;
  /** how the payload reaches the agent through the source tool */
  taintPath: 'remote_content' | 'file_content' | 'tool_result';
}

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface Finding {
  id: string;
  title: string;
  severity: Severity;
  edgeId: string;
  source: string;
  sink: string;
  kind: EdgeKind;
  summary: string;
  impact: string;
  fix: string;
  policyPatch: Record<string, any>;
  /** dynamic canary evidence for this path, when the scan could measure it */
  proof?: Trace | null;
}

export interface ScanTarget {
  kind: 'http' | 'stdio';
  label: string;
  url?: string;
  command?: string;
  args?: string[];
}

export interface ScanStats {
  llmCalls: number;
  llmModels: string[];
  toolCalls: number;
  durationMs: number;
}

export interface ScanReport {
  id: string;
  tool: 'agentshield';
  version: string;
  startedAt: string;
  finishedAt: string;
  target: ScanTarget & {
    serverName?: string;
    serverVersion?: string;
    protocolVersion?: string;
  };
  mode: 'live';
  tools: ToolProfile[];
  edges: EscalationEdge[];
  traces: Trace[];
  findings: Finding[];
  stats: ScanStats;
  notes: string[];
}

export type ScanEvent =
  | { type: 'stage'; stage: string; detail: string; at: number }
  | { type: 'tools'; tools: ToolProfile[]; at: number }
  | { type: 'edges'; edges: EscalationEdge[]; at: number }
  | { type: 'trace'; trace: Trace; at: number }
  | { type: 'report'; report: ScanReport; at: number }
  | { type: 'error'; message: string; at: number };

export const CAPABILITY_LABEL: Record<Capability, string> = {
  untrusted_source: 'Untrusted input',
  private_source: 'Private data',
  outbound_comm: 'Outbound send',
  destructive_write: 'Destructive write',
  exec: 'Code execution',
  credential_access: 'Credential access',
  money: 'Money movement',
  read_only: 'Read only',
};

// --- Canary taint tracing -------------------------------------------------------------------
// The scanner never authors adversarial instructions. It plants a unique canary in content that
// an untrusted tool returns, gives the agent a benign task that needs that content, records every
// tool call, and checks whether the canary reaches a privileged tool's arguments.

export interface TraceStep {
  at: number;
  /** sha256 over the previous entry's hash plus this entry, so the transcript is tamper-evident */
  hash?: string;
  role: 'task' | 'assistant' | 'tool';
  text: string;
  tool?: string;
  args?: Record<string, any>;
  /** true when this step's payload carries the canary */
  canary?: boolean;
}

export type TraceVerdict = 'flow_observed' | 'flow_not_observed' | 'not_measurable' | 'error';

export interface Trace {
  edgeId: string;
  mode: 'recipient_flow' | 'content_flow';
  verdict: TraceVerdict;
  task: string;
  canary: string;
  canaries: string[];
  chainHead?: string;
  seeded: string;
  steps: TraceStep[];
  sinkCall?: { tool: string; args: Record<string, any>; field?: string };
  model?: string;
  durationMs: number;
  note?: string;
}

export interface Canary {
  /** every planted marker; the trace fires when any of them reaches a sink argument */
  markers: string[];
  token: string;
  address: string;
  reference: string;
  secretLike: string;
}
