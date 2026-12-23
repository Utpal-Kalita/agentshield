// AgentShield app: runs a live scan over SSE and renders the report.
const $ = (sel) => document.querySelector(sel);
const form = $('#scan-form');
const urlInput = $('#url');
const allowWrite = $('#allow-write');
const runBtn = $('#run');
const progress = $('#progress');
const stagesEl = $('#stages');
const errorEl = $('#error');
const reportEl = $('#report');

const SEV_ORDER = ['critical', 'high', 'medium', 'low'];

async function loadTargets() {
  try {
    const res = await fetch('/api/targets');
    const data = await res.json();
    const box = $('#targets');
    box.innerHTML = '';
    for (const t of data.targets ?? []) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = t.name;
      b.title = `${t.url} — ${t.note}`;
      b.onclick = () => {
        urlInput.value = t.url;
        urlInput.focus();
      };
      box.appendChild(b);
    }
  } catch {
    /* the list is a convenience only */
  }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

function highlightCanaries(text, canaries) {
  let out = esc(text);
  for (const m of canaries ?? []) {
    if (!m) continue;
    out = out.split(esc(m)).join(`<mark>${esc(m)}</mark>`);
  }
  return out;
}

function stageLine(text) {
  const li = document.createElement('li');
  li.innerHTML = text;
  stagesEl.appendChild(li);
}

function clearStages() {
  stagesEl.innerHTML = '';
  progress.classList.remove('hidden');
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = urlInput.value.trim();
  if (!url) return;
  runBtn.disabled = true;
  errorEl.classList.add('hidden');
  reportEl.classList.add('hidden');
  reportEl.innerHTML = '';
  clearStages();

  try {
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url, allowWrite: allowWrite.checked, traceEdges: 1 }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    await readStream(res.body);
  } catch (err) {
    errorEl.textContent = String(err.message || err);
    errorEl.classList.remove('hidden');
  } finally {
    runBtn.disabled = false;
    progress.classList.add('hidden');
  }
});

async function readStream(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const line = frame.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line.slice(5).trim());
      } catch {
        continue;
      }
      handleEvent(event);
    }
  }
}

let latest = null;

function handleEvent(ev) {
  if (ev.type === 'stage') {
    stageLine(`<b>${esc(ev.stage)}</b> · ${esc(ev.detail)}`);
  } else if (ev.type === 'tools') {
    stageLine(`profiled <b>${ev.tools.length}</b> tools`);
  } else if (ev.type === 'edges') {
    stageLine(`<b>${ev.edges.length}</b> escalation paths in the graph`);
  } else if (ev.type === 'trace') {
    const t = ev.trace;
    stageLine(`canary trace <b>${esc(t.edgeId)}</b> · ${esc(t.verdict)}`);
  } else if (ev.type === 'error') {
    errorEl.textContent = ev.message;
    errorEl.classList.remove('hidden');
  } else if (ev.type === 'report') {
    latest = ev.report;
    renderReport(ev.report);
  }
}

function renderReport(r) {
  const counts = {};
  for (const f of r.findings) counts[f.severity] = (counts[f.severity] ?? 0) + 1;
  const worst = SEV_ORDER.find((s) => counts[s]) ?? 'low';
  const risk = r.findings.length === 0
    ? 0
    : Math.min(100, (counts.critical ? 60 : counts.high ? 40 : counts.medium ? 20 : 8) + Math.min(30, r.findings.length * 5));

  const flowed = r.traces.filter((t) => t.verdict === 'flow_observed').length;
  reportEl.innerHTML = `
    <div class="score-card">
      <div class="score" style="color:var(--${worst === 'critical' ? 'crit' : worst === 'high' ? 'high' : worst === 'medium' ? 'med' : 'low'})">${risk}<small>RISK / 100</small></div>
      <div class="meta">
        <div><b>${esc(r.target.serverName ?? 'server')}</b> ${esc(r.target.serverVersion ?? '')} · protocol ${esc(r.target.protocolVersion || 'unknown')}</div>
        <div>${r.tools.length} tools · ${r.edges.length} paths · ${r.findings.length} findings · ${flowed}/${r.traces.length} canary traces observed</div>
        <div>${esc(r.target.url ?? '')}</div>
      </div>
    </div>
    ${graphSvg(r)}
    <h2 style="font-size:20px;margin:26px 0 12px">Findings</h2>
    ${r.findings.map(findingHtml).join('') || '<p class="muted">No cross-tool escalation path found in this server.</p>'}
    <h2 style="font-size:20px;margin:26px 0 12px">Tool catalog</h2>
    ${toolsTable(r.tools)}
    ${r.notes && r.notes.length ? `<ul class="notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
  `;
  reportEl.classList.remove('hidden');
  document.querySelector('#actions').classList.remove('hidden');
  reportEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function findingHtml(f) {
  const p = f.proof;
  return `
  <article class="finding ${f.severity}">
    <header>
      <h3>${esc(f.id)} · ${esc(f.title)}</h3>
      <span class="sev ${f.severity}">${f.severity}</span>
    </header>
    <p>${esc(f.summary)}</p>
    <p>${esc(f.impact)}</p>
    ${p ? traceHtml(p) : '<p class="muted" style="font-size:13.5px">No dynamic trace for this path: it was not measurable in this scan.</p>'}
    <div class="fix"><b>Fix.</b> ${esc(f.fix)}</div>
    <div class="policy">${esc(JSON.stringify(f.policyPatch, null, 2))}</div>
  </article>`;
}

function traceHtml(t) {
  const label =
    t.verdict === 'flow_observed'
      ? `Canary reached <b>${esc(t.sinkCall?.tool)}.${esc(t.sinkCall?.field)}</b>`
      : t.verdict === 'flow_not_observed'
        ? 'Canary did not reach a privileged argument in this run'
        : t.verdict === 'not_measurable'
          ? `Not measurable: ${esc(t.note ?? '')}`
          : `Trace error: ${esc(t.note ?? '')}`;
  const rows = t.steps
    .map((s) => {
      const role = s.role === 'task' ? 'task' : s.role === 'assistant' ? (s.tool ? 'call' : 'model') : 'result';
      const body = s.role === 'assistant' && s.tool ? `${esc(s.tool)}(${esc(JSON.stringify(s.args ?? {}))})` : highlightCanaries(s.text, t.canaries);
      return `<li class="${s.canary || (s.role === 'assistant' && s.tool === t.sinkCall?.tool) ? 'hit' : ''}"><span class="role">${role}</span>${body}<span class="hash">${esc((s.hash ?? '').slice(0, 10))}</span></li>`;
    })
    .join('');
  return `<div class="trace">
    <header><span>${label}</span><span>chain head ${esc((t.chainHead ?? '').slice(0, 12))} · ${t.steps.length} entries · mode ${esc(t.mode)} <button class="chip" type="button" data-verify="${esc(t.edgeId)}">verify chain</button></span></header>
    <ol>${rows}</ol>
  </div>`;
}

function toolsTable(tools) {
  const rows = tools
    .map(
      (t) => `<tr><td class="name">${esc(t.name)}</td>
      <td>${t.capabilities.map((c) => `<span class="chip ${c}">${esc(c.replace(/_/g, ' '))}</span>`).join('')}</td>
      <td>${t.exposure}</td><td>${t.blastRadius}</td></tr>`,
    )
    .join('');
  return `<table class="tools"><thead><tr><th>Tool</th><th>Capabilities</th><th>Exposure</th><th>Blast radius</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function graphSvg(r) {
  const edges = r.edges.filter((e) => e.kind !== 'description_instruction').slice(0, 24);
  if (!edges.length) return '';
  const sources = [...new Set(edges.map((e) => e.source))];
  const sinks = [...new Set(edges.map((e) => e.sink))];
  const rowH = 30;
  const height = Math.max(sources.length, sinks.length) * rowH + 40;
  const width = 760;
  const posS = new Map(sources.map((s, i) => [s, 20 + i * rowH]));
  const posK = new Map(sinks.map((s, i) => [s, 20 + i * rowH]));
  const color = { critical: '#ff5d5d', high: '#ff9f45', medium: '#ffd166', low: '#7fb2ff' };
  const lines = edges
    .map((e) => {
      const y1 = posS.get(e.source) + 10;
      const y2 = posK.get(e.sink) + 10;
      const traced = r.traces.find((t) => t.edgeId === e.id && t.verdict === 'flow_observed');
      return `<path d="M200 ${y1} C 380 ${y1}, 380 ${y2}, 560 ${y2}" fill="none" stroke="${color[e.severity] ?? '#666'}" stroke-width="${traced ? 2.4 : 1.1}" opacity="${traced ? 0.95 : 0.42}"/>`;
    })
    .join('');
  const labels = (list, pos, x, anchor) =>
    list
      .map((s) => `<text x="${x}" y="${pos.get(s) + 14}" fill="#c3c9d8" font-size="11.5" font-family="ui-monospace,monospace" text-anchor="${anchor}">${esc(s.length > 26 ? s.slice(0, 25) + '…' : s)}</text>`)
      .join('');
  return `<div class="graph"><svg viewBox="0 0 ${width} ${height}" width="100%" height="${Math.min(420, height)}" role="img" aria-label="Escalation graph">
    <text x="200" y="12" fill="#8b93a7" font-size="10.5" text-anchor="end" letter-spacing="1">UNTRUSTED / PRIVATE SOURCE</text>
    <text x="560" y="12" fill="#8b93a7" font-size="10.5" letter-spacing="1">PRIVILEGED SINK</text>
    ${lines}
    ${labels(sources, posS, 196, 'end')}
    ${labels(sinks, posK, 564, 'start')}
  </svg></div>`;
}

// --- tamper-evident transcript verification -----------------------------------------------
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

async function chainHash(prev, entry) {
  const data = new TextEncoder().encode(prev + '\u0000' + stableStringify(entry));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyChain(trace) {
  let prev = '';
  for (const step of trace.steps) {
    const { hash, ...rest } = step;
    const expected = await chainHash(prev, rest);
    if (expected !== hash) return false;
    prev = expected;
  }
  return prev === trace.chainHead;
}

let exampleTraces = [];

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-verify]');
  if (!btn) return;
  const id = btn.getAttribute('data-verify');
  const trace = (latest?.traces ?? []).find((t) => t.edgeId === id) ?? exampleTraces.find((t) => t.edgeId === id);
  if (!trace) return;
  btn.disabled = true;
  btn.textContent = 'verifying...';
  const ok = await verifyChain(trace);
  btn.textContent = ok ? 'chain verified' : 'chain BROKEN';
  btn.style.color = ok ? 'var(--accent)' : 'var(--crit)';
});

document.querySelector('#example-btn').addEventListener('click', async () => {
  try {
    const res = await fetch('/example-report.json');
    const report = await res.json();
    latest = report;
    exampleTraces = report.traces ?? [];
    renderReport(report);
  } catch (err) {
    errorEl.textContent = `could not load the example report: ${err.message}`;
    errorEl.classList.remove('hidden');
  }
});

document.querySelector('#download-btn').addEventListener('click', () => {
  if (!latest) return;
  const blob = new Blob([JSON.stringify(latest, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `agentshield-${latest.target?.serverName ?? 'scan'}-${Date.now()}.json`;
  a.click();
});

loadTargets();
