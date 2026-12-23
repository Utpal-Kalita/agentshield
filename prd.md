# PRD — AgentShield

## Problem

An agent is only as safe as the composition of its tools. Individually reasonable MCP servers add up
to an unsafe whole: a fetch tool returns a page, a mail tool sends messages, a file tool writes and
deletes. When a model treats content as instructions, the fetch tool's output can choose the mail
tool's recipient. Security reviews look at each server in isolation, so the pair is never examined.

## Users

- Developers shipping agents that hold MCP servers with mixed read and write capability.
- Security reviewers who must approve an agent stack before deployment.
- Teams adopting third-party MCP servers who need to know what a server can do before trusting it.

## Goals

1. Read a server's real tool catalog over the real protocol, with no fixtures.
2. Show, per tool, what it can read and what it can do, with exposure and blast-radius scores.
3. Show the cross-tool paths where one tool's output can steer another tool's privilege.
4. Measure, not assume: canary traces that prove content flow with a hash-chained transcript.
5. Produce an actionable fix per finding plus a least-privilege policy patch.
6. State the limits of the method in the product itself.

## Non-goals

- Authoring adversarial payloads or running crafted attacks.
- Behaviour-only attacks, denial of service, single-tool jailbreaks.
- Guaranteeing safety; the tool reports what it measured.

## Requirements

- MCP client for streamable HTTP and stdio.
- Capability classifier: heuristics plus one model pass, merged conservatively.
- Escalation graph with severity, confidence and reasoning per edge.
- Description-borne instruction detector.
- Canary tracing: four marker shapes, benign task, recorded calls, hash chain.
- Report: risk score, findings, evidence transcript, fix, policy patch.
- Web app with live scan of any endpoint; CLI for local and remote servers.
- Deploy on Cloudflare Workers; demo target deployed as its own real MCP server.

## Success criteria

- A scan of a real third-party server completes and reports honestly, including zero findings.
- A canary trace on a real server produces `flow_observed` with the marker visible in the sink field.
- The transcript hash chain verifies end to end.
- A reviewer can read one finding and know what to change.
