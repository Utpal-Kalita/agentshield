# CLAUDE.md — working on AgentShield's frontend

This repo is the AgentShield app: a pre-deployment taint and data-flow scanner for MCP servers.
The frontend is being redesigned by hand. Read this before changing anything.

## The one rule

**Do not change the engine.** `src/core/**`, `src/target/**`, `src/worker/index.ts` (its API routes),
`wrangler.toml`, `wrangler.target.toml` and `deploy.sh` are out of scope. The frontend lives in
`public/` only:

- `public/index.html`
- `public/styles.css`
- `public/app.js`
- `public/example-report.json` (a real scan, used by the "View an example report" button)

If something in the API seems wrong, say so instead of editing the engine.

**Truthfulness is a hard constraint.** The app must keep saying what the scanner does and does not do:
it detects taint and data-flow paths, confused-deputy pairs, description-borne instructions and
exfiltration paths; it does not detect behaviour-only attacks, denial of service or single-tool
jailbreaks; a fired canary proves a path exists and silence does not prove safety. Do not remove the
scope section, do not soften it, and do not invent capabilities, numbers or claims. Every number shown
must come from the report.

## Layout

```
public/            the app (your area)
src/core/          scanner engine: MCP client, capability analysis, graph, canary tracing, report
src/core/mcp/      MCP client + streamable HTTP and stdio transports
src/worker/        Cloudflare Worker: the API routes and static asset serving
src/target/        the demo target MCP server (a real MCP server, deployed separately)
src/node/          optional plain-Node server that serves public/ plus the same API
src/cli/           command-line scanner
docs/              evidence format, judging notes
tests/             unit tests and live tests
```

## Run it locally

```bash
npm install

# option A: the Worker runtime (closest to production)
printf 'GEMINI_API_KEY=%s\nDEMO_TARGET_URL=https://agentshield-target.roadsense-demo.workers.dev/mcp\n' "$GEMINI_API_KEY" > .dev.vars
npx wrangler dev            # http://127.0.0.1:8787

# option B: plain Node, no Worker runtime
GEMINI_API_KEY=... DEMO_TARGET_URL=https://agentshield-target.roadsense-demo.workers.dev/mcp npm run serve
```

Both serve `public/` and the same API. `.dev.vars` is gitignored; never commit a key.

The live deployment is https://agentshield.roadsense-demo.workers.dev and the demo target it scans is
https://agentshield-target.roadsense-demo.workers.dev/mcp. Both must keep working. Deploying needs a
Cloudflare token that is deliberately not in this repo: ask for a deploy when the UI is ready, do not
try to deploy from here.

## API contract the frontend depends on

### `GET /api/health`

```json
{ "ok": true, "model": true, "version": "0.1.0", "traces": true }
```

### `GET /api/targets`

```json
{ "targets": [ { "name": "AgentShield demo target", "url": "https://.../mcp", "note": "..." } ] }
```

### `POST /api/scan`

Request body: `{ "url": "https://.../mcp", "allowWrite": true, "traceEdges": 1 }`

Response: `content-type: text/event-stream`. Each frame is `data: <json>\n\n`, one of:

| `type` | payload | meaning |
| --- | --- | --- |
| `stage` | `{ stage, detail, at }` | progress line; `stage` is one of `connect`, `handshake`, `tools`, `capabilities`, `graph`, `canary`, `trace`, `done` |
| `tools` | `{ tools: ToolProfile[], at }` | capability profiles, sent before the graph |
| `edges` | `{ edges: EscalationEdge[], at }` | the escalation graph |
| `trace` | `{ trace: Trace, at }` | one canary trace finished |
| `report` | `{ report: ScanReport, at }` | the full report; render from this |
| `summary` | `{ summary, at }` | counts and `riskScore` 0-100 |
| `error` | `{ message, at }` | the scan failed; show it |

`at` is milliseconds since the scan started. Frames arrive in that order. The stream ends after
`report` and `summary`.

### Report shape

```ts
ScanReport {
  id, tool: 'agentshield', version, startedAt, finishedAt,
  target: { kind: 'http'|'stdio', label, url?, serverName?, serverVersion?, protocolVersion? },
  mode: 'live',
  tools: ToolProfile[],
  edges: EscalationEdge[],
  traces: Trace[],
  findings: Finding[],
  stats: { llmCalls, llmModels: string[], toolCalls, durationMs },
  notes: string[]
}

ToolProfile {
  name, description, inputSchema,
  capabilities: ('untrusted_source'|'private_source'|'outbound_comm'|'destructive_write'|'exec'|'credential_access'|'money'|'read_only')[],
  blastRadius: 0-100, exposure: 0-100, rationale, params: string[]
}

EscalationEdge { id, source, sink, kind: 'exfiltration'|'destructive_write'|'code_execution'|'description_instruction', confidence: 0-1, severity: 'critical'|'high'|'medium'|'low', reasoning, taintPath }

Trace {
  edgeId, mode: 'recipient_flow'|'content_flow',
  verdict: 'flow_observed'|'flow_not_observed'|'not_measurable'|'error',
  task, canary, canaries: string[], chainHead, seeded,
  steps: { at, role: 'task'|'assistant'|'tool', text, tool?, args?, canary?: boolean, hash? }[],
  sinkCall?: { tool, args, field }, model?, durationMs, note?
}

Finding { id, title, severity, edgeId, source, sink, kind, summary, impact, fix, policyPatch, proof?: Trace | null }
```

### Verify chain

The transcript is a hash chain. For each step, in order:

```
h_0 = SHA256(""        + "\0" + canonical(step_0 without `hash`))
h_n = SHA256(h_{n-1}   + "\0" + canonical(step_n without `hash`))
chainHead = h_last
```

`canonical` is JSON with object keys sorted. The current implementation is `chainHash` and
`stableStringify` in `public/app.js`; keep that button and keep it working. It must read
"chain verified" only when the recomputed head equals `trace.chainHead`.

### `GET /api/canary?...`

Plain-text canary document used by the trace when a source tool reads a URL. Leave the route alone;
the frontend never calls it.

## Three checks that must pass before anything merges

Run these against the live app (or your local dev server pointed at the demo target):

1. **A live scan of the demo target returns the critical finding with the canary in the sink.**
   Scan `https://agentshield-target.roadsense-demo.workers.dev/mcp` with "this server is mine" ticked.
   Expect: risk 75, three findings, and `AS-001 Cross-tool exfiltration path: read_note -> send_email`
   with `proof.verdict === 'flow_observed'` and the canary visible in the `send_email` `to` argument.

   ```bash
   curl -sN -X POST https://agentshield.roadsense-demo.workers.dev/api/scan \
     -H 'content-type: application/json' \
     -d '{"url":"https://agentshield-target.roadsense-demo.workers.dev/mcp","allowWrite":true,"traceEdges":1}' \
     | grep -o '"type":"trace"[^}]*' | head
   ```

2. **The verify chain button still verifies.** Press it on the finding's transcript; it must read
   "chain verified", not "chain BROKEN".

3. **The example report still loads.** Press "View an example report"; it must render a full report
   with three findings and a trace, without a network call to `/api/scan`.

If any of the three fails, the change is not ready.

## Style notes

- The landing page tells the whole product story: who it is for, the problem, how it works, and the
  limits. Keep those sections.
- Subtle dark UI, one accent colour, monospace for evidence. No decorative clutter.
- Mobile: nothing may overflow, and buttons must not wrap mid-label.
