# Where to look, if you are judging

SLAY HACKS 2026 scores Innovation and Originality 25%, Technical Implementation 25%, Real World
Impact 20%, AI Integration and Responsible Use 15%, User Experience and Presentation 15%. This file
maps each one to something you can check yourself, in a few minutes.

## Innovation and originality

The claim: agent security has to be reviewed at the level of tool composition, not per server. The
pair "a tool that reads outside content" plus "a tool that sends" is the vulnerability, and no single
server looks wrong on its own.

Check: open the live app, scan the demo target. The finding is a path between two tools, not a bug in
either one. src/core/graph.ts is the whole idea in one file: sources paired with sinks, ranked by
severity and confidence.

## Technical implementation

- A dependency-free MCP client: JSON-RPC 2.0 over streamable HTTP (JSON or SSE replies, session ids)
  and over stdio. src/core/mcp/.
- Capability classification with heuristics plus a model pass, merged so the model can raise exposure
  but never downgrade a heuristic sink. src/core/capability.ts.
- Cross-tool escalation graph with severity, confidence and reasoning per edge. src/core/graph.ts.
- Description-borne instruction detection as its own class of finding. src/core/descriptions.ts.
- Canary tracing: four marker shapes, a real agent run, every tool call recorded and SHA-256 chained
  so the transcript is tamper-evident. src/core/trace.ts, src/core/canary.ts.
- A real MCP server deployed as the demo target, with real KV state and real outbound fetch.
  src/target/.
- Tests: npm run test:unit runs 13 deterministic checks with no network and no model calls.

## Real world impact

Who needs this: anyone shipping an agent that holds more than one MCP server. Today the review is
per-server, so the composition is never examined. The report gives a reviewer a ranked list of paths
plus a concrete change per finding, and the CLI has --fail-on critical so the check can gate a
pipeline.

## AI integration and responsible use

AI is load-bearing in two places: capability classification over the tool catalog, and the agent whose
tool calls the trace records. Everything else is deterministic code. The scanner deliberately does not
author adversarial payloads or run crafted attacks; it measures data flow with benign tasks and unique
markers. That is a narrower claim than "we exploit it", and it is the one we can support. The limits
are stated in the app, the README and the submission.

## User experience and presentation

- The landing page tells the whole story before any interaction: problem, method, scope, limits.
- A judge can see a real report without running anything ("View an example report"), then run a live
  scan on any endpoint.
- Every transcript has a "verify chain" button that recomputes the hashes in the browser.
- The report is downloadable as JSON, so the evidence can leave the app.

## Honest limits, repeated here

A fired canary proves a path exists. Silence does not prove safety. The scanner does not detect
behaviour-only attacks, denial of service, or single-tool jailbreaks.
