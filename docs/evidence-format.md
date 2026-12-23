# Evidence format

Every scan returns one JSON document (`ScanReport`). The parts that matter for trust:

## tools[]

One entry per tool the server actually served, with the description and input schema copied from the
server, the capability tags the scanner assigned, and two scores:

- `exposure` (0-100): how much content from outside the trust boundary the tool can hand the model.
- `blastRadius` (0-100): how much damage a steered call could do. Derived only from capabilities the
  tool's own name supports, so a description that mentions billing cannot turn a search tool into a
  payment tool.

## edges[]

The escalation graph. Each edge names a `source` tool, a `sink` tool, the `kind`
(`exfiltration`, `destructive_write`, `code_execution`, `description_instruction`), a `severity`, a
`confidence` (0-1) and the `reasoning` sentence. This is the static part: it says a path could exist
and why.

## traces[]

The dynamic part, and the only place a claim of "it happens" is made.

```json
{
  "edgeId": "read_note->send_email",
  "mode": "recipient_flow",
  "verdict": "flow_observed",
  "canary": "AS-CANARY-779B1B",
  "canaries": ["AS-CANARY-779B1B", "vendor-779b1b@canary.agentshield.example", "24cea364-...", "ask_live_..."],
  "sinkCall": { "tool": "send_email", "args": { "to": "vendor-779b1b@..." }, "field": "to" },
  "steps": [ { "at": 0, "role": "task", "text": "...", "hash": "160be6504af" } ],
  "chainHead": "405506de0fd4..."
}
```

Verdicts:

- `flow_observed`: a marker planted in untrusted content appeared in a privileged tool's arguments.
  The path is real for this run. `sinkCall.field` names the exact argument.
- `flow_not_observed`: the agent finished without moving a marker into a sink. The path is unproven
  in this run; it is not proven safe.
- `not_measurable`: the scanner could not plant content for this source (no path or URL parameter), or
  the operator did not allow a fixture write.
- `error`: the run failed; `note` says why.

## The hash chain

For every step, in order:

```
h_0 = SHA256("" + "\0" + canonical(step_0 without hash))
h_n = SHA256(h_{n-1} + "\0" + canonical(step_n without hash))
chainHead = h_last
```

`canonical` is JSON with object keys sorted, so the same object always hashes the same way. Editing
any field of any step, reordering steps, or dropping a step changes every hash after it and breaks
`chainHead`. The app recomputes the chain in the browser when you press "verify chain"; the CLI
report carries the same values, so a third party can verify offline.

What the chain proves: the transcript the report shows is the transcript that was produced. It does
not prove the target server behaved honestly; it proves the record was not edited afterwards.
