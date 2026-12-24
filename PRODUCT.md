# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary: developers shipping agents.** They hold MCP servers with mixed read and write capability and want to check the stack before they deploy it.

Secondary:
- Security reviewers who must approve an agent stack before deployment.
- Teams adopting third-party MCP servers who need to know what a server can do before trusting it.

## Product Purpose

AgentShield is a pre-deployment data-flow and taint scanner for MCP servers and agent tool stacks. An agent is only as safe as the composition of its tools: a read tool's output can choose a privileged tool's arguments (the confused deputy), and reviewing each server in isolation never examines the pair.

Near-term success is winning over the SLAY HACKS 2026 judges: they understand it quickly, run the demo scan and trust the evidence. `docs/judging.md` maps each criterion to a file or a click in the app.

## Positioning

It measures rather than assumes. It reads the real tool catalog over the real protocol, plants unique canaries in untrusted content, runs a real agent on a benign task, and records every tool call in a hash-chained transcript the browser can re-verify. It does not write attack text or run crafted attacks.

## Operating Context

- The web app scans any MCP endpoint that speaks streamable HTTP, live. The CLI also scans local stdio servers and can gate CI by severity.
- A scan streams progress, then a report: risk score, tool capability profiles, escalation graph, findings with fixes and policy patches, and canary traces.
- Live app: https://agentshield.roadsense-demo.workers.dev. Demo target: https://agentshield-target.roadsense-demo.workers.dev/mcp.

## Capabilities and Constraints

- In scope: taint and data-flow paths through tool output, confused-deputy pairs, instructions carried in tool descriptions, exfiltration paths.
- Out of scope: behaviour-only attacks, denial of service, single-tool jailbreaks, any guarantee of safety.
- A fired canary proves a path exists; silence does not prove safety. The scope section must stay and must not be softened.
- Every number shown must come from the report. Never invent capabilities, numbers or claims.
- Frontend work stays in `public/`. The engine, Worker API, wrangler configs and `deploy.sh` are out of bounds.
- The landing page keeps its full story: who it is for, the problem, how it works, the limits.
- The "Verify chain" and "View an example report" controls must keep working. `CLAUDE.md` holds the API contract and the three checks that must pass before a merge.
- Writing a canary fixture to a server is opt-in and off by default.
- On mobile nothing may overflow, and buttons must not wrap mid-label.

## Brand Commitments

- Name: AgentShield.
- Binding constraints from `CLAUDE.md`: subtle dark UI, one accent colour, monospace for evidence, no decorative clutter.

## Evidence on Hand

- `public/example-report.json`: a real scan, used by the example report button.
- `scans/demo-report.json`: a demo scan report.
- `docs/images/`, `shots/`: screenshots of the landing page and reports, including a third-party server with zero findings.
- `docs/evidence-format.md`: the transcript and hash-chain format.
- No testimonials, customers, usage figures or press are on hand. Do not fabricate them.

## Product Principles

1. Show measured evidence before conclusions.
2. State the limits of the method in the product itself.
3. The composition of tools is the subject, not any single tool.
4. A reader of one finding should know what to change.

## Accessibility & Inclusion

Open decision: no required standard has been chosen.
