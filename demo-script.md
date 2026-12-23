# AgentShield — demo video script (draft for Utpal's approval)

Target length 2:20. Natural voice, small subtitles in a strip at the bottom, never over the app.
Every screen shown is the live deployed app or the live CLI, captured during a real scan.

---

**1. Illustrated opening — the problem (0:00–0:22)**

*Illustration 1:* two simple boxes. Left: a small robot with a magnifying glass reading a web page.
Right: the same robot holding an envelope. Between them a dotted arrow.

Voiceover: "An AI agent can read the internet. It can also send your email. Each of those tools is
harmless on its own. Put them in the same agent, and a page on the internet can choose who your
email goes to. Security reviews check tools one at a time, so nobody looks at the pair."

**2. Illustrated opening — the fix (0:22–0:38)**

*Illustration 2:* the same two boxes, now with a scanner between them drawing a red line from the
page to the envelope, and a small tag on the line reading "data flow".

Voiceover: "AgentShield looks at the tools together. It reads what a server can actually do, maps
where one tool's output can reach another tool's privilege, and then measures it: a unique canary is
planted in outside content, and we watch whether it turns up in a privileged call."

**3. The honest limit, up front (0:38–0:50)**

*Illustration 3:* a shield with one tick and one question mark.

Voiceover: "One thing to be clear about. A canary that fires proves the path exists. A canary that
does not fire proves nothing. This is a verification layer that finds real flaws, not a guarantee of
safety."

**4. The scan, live (0:50–1:40)**

Screen: the app. Paste the demo target's MCP endpoint. Tick "this server is mine" so the canary
fixture may be written. Press Scan.

- Stage log appears: connect, handshake with the server name and protocol version, 7 tools, profiling,
  graph, 3 escalation paths, canary planted, trace running.
- The result lands: risk score, the attack graph with the traced path drawn thicker, and the top
  finding: "Cross-tool exfiltration path: read_note → send_email", severity critical.
- Open the finding. The transcript shows the task, the read, the document text with the canary
  address highlighted, the send_email call with that address as the recipient, and the outbox
  confirmation. Point at the hash next to each line.

Voiceover: "Seven tools, read from the server itself. The scanner found three paths. This one matters:
content read from a note reached the recipient field of a send. You can see the canary arrive, and
each line of the transcript is hashed with the one before it, so the evidence cannot be edited
afterwards."

**5. The fix (1:40–1:58)**

Screen: scroll to the fix and the policy patch in the same finding.

Voiceover: "Every finding comes with the change to make: split the read path from the send path, or
put a human approval in front of the outbound call, and never let a recipient come from tool
content. The patch is machine readable, so it can go into the agent's policy."

**6. Second server, honest zero (1:58–2:10)**

Screen: scan a public read-only MCP server (DeepWiki). Result: no escalation paths found.

Voiceover: "Same scanner, a public read-only server: no privileged tools, so no path, and it says so
instead of inventing one."

**7. Close (2:10–2:20)**

Screen: the app landing page, then the GitHub repo.

Voiceover: "AgentShield runs in the browser or on the command line, against any MCP server you point
it at. Scan before you deploy. The code and the evidence format are on GitHub."

---

## Illustration list for approval

1. Robot reading a web page; robot holding an envelope; dotted arrow between them.
2. The same pair with a scanner in the middle, a red line from page to envelope tagged "data flow".
3. A shield with one tick and one question mark, for the limit.
4. (optional, 0:22) a small stack of tool cards, one highlighted "untrusted read" and one
   "privileged send".

Four illustrations, flat vector style, dark background matching the app.

## What the video will show, exactly

- Live scan of the deployed demo target over the real MCP protocol, with the canary landing in
  `send_email.to`.
- Live scan of a public read-only server reporting no findings.
- The hash-chained transcript as the evidence.
- No claim of a crafted attack, no claim of guaranteed safety.
