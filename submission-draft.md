# Devpost submission draft — AgentShield (SLAY HACKS 2026)

Status: draft for Utpal's approval. Nothing submitted. Placeholders marked [[ ]].

## Project name

AgentShield

## Elevator line (one sentence)

A pre-deployment scanner that reads a real MCP server's tools and measures where one tool's output
can reach another tool's privilege.

## Inspiration

Agents are shipped with tool belts: one tool fetches pages, one sends email, one writes files, one
deletes records. Each is reasonable alone. Together they are a confused deputy: a page on the
internet can decide who your email goes to. Reviews check servers one at a time, so the pair is
never examined. We wanted a check you can run before deployment, and we wanted it to produce
evidence rather than opinions.

## What it does

AgentShield connects to an MCP server over the real protocol, performs the handshake, and reads the
tool names, descriptions and JSON schemas the server actually serves. It profiles each tool: does it
return outside content, private data, send data out, write, or execute. It builds an escalation
graph of source-to-sink paths, flags tool descriptions that read as instructions to the model, and
then measures the most severe paths: unique canaries are planted in untrusted content, a real model
runs a benign task, every tool call is recorded, and the report says whether a canary reached a
privileged argument. Each transcript line is SHA-256 chained to the previous one, so the evidence
cannot be quietly edited.

## How we built it

- A dependency-free MCP client: JSON-RPC 2.0 over streamable HTTP (POST with JSON or SSE replies,
  session ids) and over stdio for local servers.
- Capability classification: keyword and schema heuristics first, then one model pass over the whole
  catalog, merged so a model can raise exposure but never downgrade a heuristic sink.
- Escalation graph with severity, confidence and reasoning per edge; description-borne instruction
  detection as its own class of finding.
- Canary tracing: four marker shapes per scan, benign task, recorded tool calls, hash-chained
  transcript, client-side chain verification in the app.
- Cloudflare Worker app with an SSE scan API, plus a second Worker that is a real MCP server used as
  the demo target (real KV state, real outbound fetch, mail delivered to its own outbox).

## AI use

Gemini's free tier is load-bearing in two places: capability classification over the tool catalog,
and the agent whose tool calls the trace records. Everything deterministic stays deterministic: the
MCP client, the transports, the graph, the severity model, marker detection and hashing. Without a
model key the scan still runs on heuristics and the report says the model pass and the trace were
skipped.

We deliberately do not author adversarial payloads or run crafted attacks. The scanner measures data
flow with benign tasks and unique markers. That is a narrower claim than "we exploit it", and it is
the claim we can stand behind.

## What we learned

- Composition is the unit of security for agents, not the server.
- A description is an instruction surface: tools whose descriptions address the model are as risky as
  tools that return untrusted text.
- Calibration is the hard part. A search tool that mentions billing is not a payment tool; blast
  radius has to come from what the tool is, not what it talks about.

## Challenges

- MCP servers differ in small ways: some reply with JSON, some with SSE; some declare capabilities
  and then wait on requests the client must answer. Implementing the protocol directly made those
  differences visible instead of hiding them behind a library.
- Keeping the evidence honest: every verdict has to say what was measured and what was not.

## What's next

- Multi-agent and multi-server graphs (agent-to-agent tool chains).
- Policy enforcement at runtime, not just a patch in the report.
- A CI mode that fails a build when a new source-to-sink path appears.

## Built with

TypeScript, Cloudflare Workers, Workers KV, Model Context Protocol (JSON-RPC 2.0 over streamable
HTTP and stdio), Google Gemini API, Web Crypto (SHA-256), vanilla JS and CSS.

## Links

- Live app: [[live app URL]]
- Demo target MCP endpoint: [[target URL]]
- Source: [[GitHub repo URL]]
- Video: [[YouTube URL]]
- Screenshots: landing page, report with attack graph, canary transcript with chain verified

## Honest scope, as it appears in the app

Detects: taint and data-flow paths, confused-deputy pairs, description-borne instructions,
exfiltration paths. Does not detect: behaviour-only attacks with no token leakage, denial of service,
single-tool jailbreaks. A fired canary proves a path exists; silence does not prove safety.
