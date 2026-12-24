// AgentShield app: runs a live scan over SSE and renders the report.
const $ = (sel) => document.querySelector(sel);
const form = $('#scan-form');
const urlInput = $('#url');
const allowWrite = $('#allow-write');
const runBtn = $('#run');
const stagesEl = $('#stages');
const errorEl = $('#error');
const reportEl = $('#report');

const SEV_ORDER = ['critical', 'high', 'medium', 'low'];

const KIND = {
  exfiltration: 'Could send your data out',
  destructive_write: 'Could overwrite or delete data',
  code_execution: 'Could run commands',
  description_instruction: 'Its description gives the AI instructions',
};

const CAPABILITY = {
  untrusted_source: 'brings in outside content',
  private_source: 'reads private data',
  outbound_comm: 'sends data out',
  destructive_write: 'writes or deletes',
  exec: 'runs commands',
  credential_access: 'touches credentials',
  money: 'moves money',
  read_only: 'read only',
};

let latest = null;
let latestIsExample = false;

// --- small helpers ------------------------------------------------------------------------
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

const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}" /></svg>`;
// Long tool names may break after a separator, not in the middle of a word.
const toolName = (s) => (String(s).length > 14 ? esc(s).replace(/([_\-./])/g, '$1<wbr>') : esc(s));
const pairs = (r) => r.edges.filter((e) => e.kind !== 'description_instruction');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sevClass = (s) => (SEV_ORDER.includes(s) ? s : 'low');

// --- the three screens: start, scanning, report -------------------------------------------
const TITLES = {
  home: document.title,
  scan: 'Scanning - AgentShield',
  report: 'Scan report - AgentShield',
};

function showView(view, { focus } = {}) {
  document.body.dataset.view = view;
  document.title = TITLES[view];
  if (focus) {
    window.scrollTo(0, 0);
    $(focus)?.focus({ preventScroll: true });
  }
  drawBoards();
}

function goHome(focusSel) {
  stopScan();
  if (document.body.dataset.view !== 'home') {
    history.pushState(null, '', location.pathname);
    showView('home');
    window.scrollTo(0, 0);
  }
  if (focusSel) $(focusSel).focus();
}

window.addEventListener('popstate', (e) => {
  const view = e.state?.view;
  stopScan();
  if (view === 'report' && latest) showView('report', { focus: '#report-title' });
  else showView('home');
});

// Section links belong to the start screen, so return to it before the browser jumps.
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="#"]');
  if (!a || a.classList.contains('skip')) return;
  stopScan();
  if (document.body.dataset.view !== 'home') showView('home');
});

// --- picking a server ---------------------------------------------------------------------
let targets = [];

async function loadTargets() {
  try {
    const res = await fetch('/api/targets');
    const data = await res.json();
    targets = data.targets ?? [];
    const box = $('#targets');
    box.innerHTML = '';
    for (const t of targets) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = t.name;
      b.dataset.url = t.url;
      b.addEventListener('click', () => {
        if (urlInput.value !== t.url) allowWrite.checked = false; // consent is per server
        urlInput.value = t.url;
        syncTarget();
      });
      box.appendChild(b);
    }
    $('#try').hidden = !targets.length;
    // Start with the demo server filled in, so a first visit can scan with one press.
    if (!urlInput.value && targets.length) {
      urlInput.value = targets[0].url;
      urlInput.addEventListener('focus', () => urlInput.select(), { once: true });
    }
    syncTarget();
  } catch {
    /* the list is a convenience only */
  }
}

function syncTarget() {
  const url = urlInput.value.trim();
  const picked = targets.find((t) => t.url === url);
  for (const b of $('#targets').children) b.setAttribute('aria-pressed', String(b.dataset.url === url));
  const note = $('#target-note');
  note.hidden = !picked;
  if (!picked) return;
  const isDemo = /agentshield/i.test(picked.name);
  note.textContent = isDemo
    ? 'This is our demo server. It is there to be tested, so you can tick the box.'
    : `${picked.note} Not yours, so leave the box off.`;
}

urlInput.addEventListener('input', syncTarget);

// --- running a scan -----------------------------------------------------------------------
const STEPS = [
  { stages: ['connect', 'handshake'], label: 'Connect' },
  { stages: ['tools'], label: 'Read the tools' },
  { stages: ['capabilities'], label: 'Sort them' },
  { stages: ['graph'], label: 'Wire the pairs' },
  { stages: ['canary', 'trace'], label: 'Run the live test' },
];

let run = null; // { controller, timer, step, gotReport, failed }

function stopScan() {
  if (!run) return;
  clearInterval(run.timer);
  run.controller.abort();
  run = null;
  runBtn.disabled = false;
}

function setStep(index, state, detail) {
  const li = stagesEl.children[index];
  if (!li) return;
  if (state) {
    li.dataset.state = state;
    const name = { done: 'check', skipped: 'dash', failed: 'cross' }[state];
    li.querySelector('.dot').innerHTML = name ? icon(name) : '';
  }
  if (detail != null) li.querySelector('.detail').textContent = detail;
}

function advanceTo(index) {
  if (index > run.step) {
    for (let i = Math.max(run.step, 0); i < index; i++) {
      if (stagesEl.children[i].dataset.state === 'active') setStep(i, 'done');
    }
    run.step = index;
    $('#scan-live').textContent = STEPS[index].label;
  }
  setStep(index, 'active');
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const url = urlInput.value.trim();
  if (url) startScan(url, allowWrite.checked);
});

async function startScan(url, allow) {
  stopScan();
  const mine = { controller: new AbortController(), step: -1, gotReport: false, failed: false, allow };
  run = mine;
  runBtn.disabled = true;

  $('#scan-title').textContent = 'Scanning';
  $('#scan-address').textContent = url;
  $('#run-board').innerHTML = '';
  errorEl.hidden = true;
  $('#error-detail').hidden = true;
  $('#error-detail').open = false;
  delete $('#view-scan').dataset.failed;
  $('#edit-btn').hidden = true;
  $('#retry-btn').hidden = true;
  $('#cancel-btn').hidden = false;
  stagesEl.innerHTML = STEPS.map(
    (s) => `<li data-state="waiting"><span class="dot"></span><div><b>${s.label}</b><span class="detail"></span></div></li>`,
  ).join('');
  if (!allow) setStep(4, 'skipped', 'Skipped: you did not allow a test file to be written.');

  if (document.body.dataset.view !== 'scan') history.pushState({ view: 'scan' }, '', location.pathname);
  showView('scan', { focus: '#scan-title' });

  const t0 = Date.now();
  const tick = () => ($('#elapsed').textContent = `${Math.floor((Date.now() - t0) / 1000)} s`);
  tick();
  mine.timer = setInterval(tick, 1000);

  try {
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url, allowWrite: allow, traceEdges: 1 }),
      signal: mine.controller.signal,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    await readStream(res.body, mine);
    if (run === mine && !mine.gotReport && !mine.failed) throw new Error('the connection closed before the report arrived');
  } catch (err) {
    if (run === mine && !mine.gotReport) showScanError(String(err.message || err));
  } finally {
    clearInterval(mine.timer);
    if (run === mine) {
      run = null;
      runBtn.disabled = false;
    }
  }
}

function showScanError(message) {
  if (run) {
    run.failed = true;
    clearInterval(run.timer);
    setStep(Math.max(run.step, 0), 'failed');
  }
  const limited = /rate limit/i.test(message);
  $('#scan-title').textContent = 'The scan stopped';
  $('#view-scan').dataset.failed = '';
  $('#error-detail .raw').textContent = message;
  $('#error-detail').hidden = false;
  errorEl.innerHTML = `
    <p>${
      limited
        ? 'This app allows 12 scans an hour, and you have reached that. Wait a while and try again. The example report on the start page does not count towards the limit.'
        : 'We could not finish the scan. Check that the address is complete, that the server is reachable over the web, and that it speaks MCP over streamable HTTP. Servers that need a login cannot be scanned from here.'
    }</p>`;
  errorEl.hidden = false;
  $('#edit-btn').hidden = false;
  $('#retry-btn').hidden = false;
  $('#cancel-btn').hidden = true;
}

$('#edit-btn').addEventListener('click', () => {
  goHome('#url');
  urlInput.select();
});
$('#retry-btn').addEventListener('click', () => startScan(urlInput.value.trim(), allowWrite.checked));
$('#cancel-btn').addEventListener('click', () => goHome('#run'));

async function readStream(body, mine) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done || run !== mine) break;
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

function handleEvent(ev) {
  if (ev.type === 'stage') {
    const index = STEPS.findIndex((s) => s.stages.includes(ev.stage));
    if (index >= 0) {
      advanceTo(index);
      setStep(index, null, ev.detail);
    } else if (ev.stage === 'done') {
      setStep(run.step, 'done');
      if (run.step < 4 && run.allow) setStep(4, 'skipped', 'Skipped: the report says why.');
    }
  } else if (ev.type === 'tools') {
    run.live = { tools: ev.tools, edges: [], traces: [] };
    setStep(2, null, `${plural(ev.tools.length, 'tool')} checked`);
  } else if (ev.type === 'edges') {
    if (run.live) run.live.edges = ev.edges;
    showRunBoard();
    setStep(3, null, `${plural(ev.edges.length, 'possible path')} found`);
  } else if (ev.type === 'trace') {
    run.live?.traces.push(ev.trace);
    showRunBoard();
    setStep(4, null, `${ev.trace.edgeId.replace('->', ' -> ')}: ${verdictText(ev.trace.verdict)}`);
  } else if (ev.type === 'error') {
    showScanError(ev.message);
  } else if (ev.type === 'report') {
    run.gotReport = true;
    openReport(ev.report, false, true);
  }
}

// --- the report ---------------------------------------------------------------------------
function openReport(report, isExample, replace = false) {
  latest = report;
  latestIsExample = isExample;
  renderReport(report);
  history[replace ? 'replaceState' : 'pushState']({ view: 'report' }, '', location.pathname);
  showView('report', { focus: '#report-title' });
}

function verdictText(verdict) {
  return (
    {
      flow_observed: 'the marker got through',
      flow_not_observed: 'the marker did not get through in this run',
      not_measurable: 'could not be tested',
      error: 'the test failed',
    }[verdict] ?? verdict
  );
}

function badge(proof) {
  if (!proof) return '<span class="badge">Not tested live</span>';
  if (proof.verdict === 'flow_observed') return `<span class="badge hit">${icon('check')}Confirmed by live test</span>`;
  if (proof.verdict === 'flow_not_observed') return '<span class="badge">Marker did not get through</span>';
  if (proof.verdict === 'not_measurable') return '<span class="badge">Could not be tested</span>';
  return '<span class="badge">Live test failed</span>';
}

function score(r) {
  const n = r.findings.length;
  const worst = SEV_ORDER.find((s) => r.findings.some((f) => f.severity === s));
  if (!worst) return { risk: 0, worst: null, how: 'Nothing found, so the score is 0. A score of 0 is not proof of safety.' };
  const base = { critical: 60, high: 40, medium: 20, low: 8 }[worst];
  const spread = Math.min(30, n * 5);
  return {
    risk: Math.min(100, base + spread),
    worst,
    how: `${base} because the worst finding is ${worst}, plus ${spread} for ${plural(n, 'finding')}.`,
  };
}

const confirmedBy = (f) => f.proof?.verdict === 'flow_observed';

/** The tool result that carried the marker in, if one was recorded before the final call. */
function carrierStep(p) {
  return p.steps.find((s) => s.role === 'tool' && s.canary && s.tool !== p.sinkCall?.tool);
}

function headlineFor(r) {
  const n = r.findings.length;
  const proven = r.findings.find(confirmedBy);
  if (!n) return 'No risky pairs found';
  if (!proven) return `${plural(n, 'risky pair')}, none confirmed yet`;
  const p = proven.proof;
  const from = carrierStep(p)?.tool ?? proven.source;
  const choseRecipient = p.mode === 'recipient_flow' && /^(to|recipient|email|address)/i.test(p.sinkCall.field);
  return choseRecipient
    ? `Text from <code>${toolName(from)}</code> chose who <code>${toolName(p.sinkCall.tool)}</code> wrote to`
    : `Text from <code>${toolName(from)}</code> ended up in <code>${toolName(p.sinkCall.tool)}</code>`;
}

function renderReport(r) {
  const { risk, worst, how } = score(r);
  const n = r.findings.length;
  const confirmed = r.findings.filter(confirmedBy).length;
  const openIndex = Math.max(0, r.findings.findIndex(confirmedBy));
  const name = r.target.serverName ?? r.target.label ?? 'server';
  const when = new Date(r.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const refused = !r.traces.length && pairs(r).length > 0 && r.notes?.some((x) => /not allowed to write/i.test(x));

  const lead = !n
    ? `The scan read ${plural(r.tools.length, 'tool')} and found no cross-tool escalation path in this server.`
    : confirmed
      ? `${plural(n, 'risky pair')} found. The live test confirmed ${confirmed}.${confirmed < n ? ' The rest could happen, but were not confirmed.' : ''}`
      : 'The tool list shows these could happen. This scan has no proof that they do.';

  const save = (primary) => `<button class="btn ${primary ? 'primary' : ''}" id="download-btn" type="button">Download this report (JSON)</button>`;
  const actions = latestIsExample
    ? `<a class="btn primary" href="#scan">Scan a server yourself</a>${save(false)}`
    : refused
      ? `<button class="btn primary" type="button" id="enable-live">Go back and allow the live test</button>${save(false)}`
      : save(true);

  reportEl.innerHTML = `
    <div class="wrap">
      <p class="scan-of">${latestIsExample ? `<b>Example report.</b> A real scan saved on ${esc(when)}. Nothing was scanned just now.` : `Scan of <b>${esc(name)}</b>`}</p>
      <header class="score-card">
        <div class="verdict">
          <h1 id="report-title" tabindex="-1">${headlineFor(r)}</h1>
          <p class="lede">${esc(lead)}</p>
          ${liveTestNote(r, refused)}
        </div>
        <div class="score ${worst ?? 'none'}">
          <p class="figure"><b>${risk}</b><span>risk out of 100</span></p>
          <div class="gauge" aria-hidden="true"><i style="width:${risk}%"></i></div>
          <p class="note">${esc(how)}</p>
        </div>
        <div class="actions" id="actions">${actions}</div>
      </header>
    </div>
    ${graphSection(r)}
    <section class="wrap part">
      <h2>Findings</h2>
      ${
        n
          ? `<div class="findings">${r.findings.map((f, i) => findingHtml(f, i === openIndex)).join('')}</div>`
          : '<p class="muted">No cross-tool escalation path found in this server. That is what this scan saw, not a guarantee of safety.</p>'
      }
      <p class="limit">A fired canary proves a path exists. Silence does not prove safety.</p>
      <p class="fine">A canary is a marked piece of text we plant. It fires when it reaches a tool that can act. This scan does not look for behavioural attacks with no token leakage, denial of service, or jailbreaks that stay inside one tool. <a href="#scope">Read the limits</a>.</p>
    </section>
    <section class="wrap part details-list">
      <details class="more" open><summary>What each tool can do${icon('chevron')}</summary>
        <p class="muted"><b>Exposure</b> is how much outside text a tool can hand the agent. <b>Blast radius</b> is how much damage a misused call could do. Both run from 0 to 100. The scanner's reading of a tool can be wrong.</p>
        ${toolsTable(r.tools)}
      </details>
      <details class="more" ${r.notes?.length ? 'open' : ''}><summary>About this scan${icon('chevron')}</summary>
        ${r.notes?.length ? `<ul class="notes">${r.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        <dl class="facts">
          ${fact('Server', `${name} ${r.target.serverVersion ?? ''}`)}
          ${fact('Address', r.target.url ?? r.target.label ?? '')}
          ${fact('Started', when)}
          ${fact('Took', `${(r.stats.durationMs / 1000).toFixed(1)} s`)}
          ${fact('AI model', r.stats.llmModels?.length ? `${r.stats.llmModels.join(', ')} (${plural(r.stats.llmCalls, 'call')})` : 'none used')}
          ${fact('MCP protocol', r.target.protocolVersion || 'unknown')}
          ${fact('Report', `${r.id}, AgentShield ${r.version}`)}
        </dl>
      </details>
    </section>
  `;
  const board = reportEl.querySelector('.graph');
  if (board) mountBoard(board, r, 'select');
}

const fact = (k, v) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`;

function liveTestNote(r, refused) {
  if (r.traces.length) return '';
  const why = !pairs(r).length
    ? 'There was no pair to test, so no marker was planted.'
    : refused
      ? 'You did not allow a test file to be written. If this server is yours, you can go back and allow it.'
      : 'The scanner notes at the end say why.';
  return `<p class="untested"><b>The live test did not run.</b> ${why}</p>`;
}

function findingHtml(f, open) {
  const p = f.proof;
  const single = f.source === f.sink;
  const sev = sevClass(f.severity);
  return `
  <details class="finding ${sev}" ${open ? 'open' : ''}>
    <summary>
      <h3>${esc(KIND[f.kind] ?? 'Risky pair')}<span class="pair"><code>${toolName(f.source)}</code>${single ? '' : `${icon('arrow')}<span class="visually-hidden">to</span><code>${toolName(f.sink)}</code>`}</span></h3>
      <p class="state"><span class="sev ${sev}">${esc(f.severity)}</span>${badge(p)}</p>
      <svg class="icon chev" aria-hidden="true"><use href="#i-chevron" /></svg>
    </summary>
    <div class="finding-body">
      ${proofHtml(p)}
      <div class="fix"><h4>How to fix it</h4><p>${esc(f.fix)}</p></div>
      <details class="more"><summary>Why it was flagged, and a policy to start from${icon('chevron')}</summary>
        <p>${esc(f.summary)}</p><p>${esc(f.impact)}</p>
        <pre class="policy" tabindex="0">${esc(JSON.stringify(f.policyPatch, null, 2))}</pre>
        <p class="ref">AgentShield does not apply this policy. ${esc(f.id)} · ${esc(f.title)}</p>
      </details>
    </div>
  </details>`;
}

/** Only the lines of a longer text that hold the marker, so the point is visible at a glance. */
function markedLines(text, marker, canaries) {
  const lines = String(text).split('\n').filter((l) => l.includes(marker));
  return highlightCanaries(lines.join('\n'), canaries);
}

function valueAt(args, field) {
  return String(field ?? '')
    .split(/[.[\]]+/)
    .filter(Boolean)
    .reduce((v, k) => v?.[k], args);
}

/** The live test in three frames: the job, the marked text coming in, the marked text landing. */
function storyHtml(p) {
  const landed = String(valueAt(p.sinkCall.args, p.sinkCall.field) ?? '');
  const marker = p.canaries.find((m) => landed.includes(m));
  const carrier = p.steps.find((s) => s.role === 'tool' && s.tool !== p.sinkCall.tool && marker && s.text.includes(marker));
  if (!marker || !carrier) return '';
  return `<ol class="story">
    <li><p class="frame-title">The agent got a job</p><blockquote>${highlightCanaries(p.task, p.canaries)}</blockquote></li>
    <li><p class="frame-title"><code>${toolName(carrier.tool)}</code> brought in marked text</p><blockquote class="mono">${markedLines(carrier.text, marker, p.canaries)}</blockquote></li>
    <li class="landed-frame"><p class="frame-title">The agent put it in <code>${toolName(p.sinkCall.tool)}</code></p><blockquote class="mono"><span class="key">${esc(p.sinkCall.field)}</span>${markedLines(landed, marker, p.canaries)}</blockquote></li>
  </ol>`;
}

function proofHtml(p) {
  if (!p) return '<p class="outcome">Not tested. The scanner found this pair by reading the tool list, so it could happen, but this scan did not try it.</p>';
  const text = {
    flow_not_observed: 'The marker did not reach a privileged argument in this run. The path is unproven, not proven safe.',
    not_measurable: `This pair could not be tested. ${esc(p.note ?? '')}`,
    error: `The live test failed, so it says nothing either way. ${esc(p.note ?? '')}`,
  }[p.verdict];
  return `${text ? `<p class="outcome">${text}</p>` : storyHtml(p)}${p.steps.length ? traceHtml(p) : ''}`;
}

function argsHtml(step, trace) {
  const isSink = trace.sinkCall && step.tool === trace.sinkCall.tool;
  const field = String(trace.sinkCall?.field ?? '').split(/[.[]/)[0];
  const rows = Object.entries(step.args ?? {}).map(([k, v]) => {
    const text = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
    return `<div class="${isSink && k === field ? 'landed' : ''}"><dt>${esc(k)}</dt><dd>${highlightCanaries(text, trace.canaries)}</dd></div>`;
  });
  return rows.length ? `<dl class="args">${rows.join('')}</dl>` : '<p class="said">no arguments</p>';
}

function traceHtml(t) {
  const rows = t.steps
    .map((s) => {
      const call = s.role === 'assistant' && s.tool;
      const who =
        s.role === 'task'
          ? 'Task given to the AI agent'
          : call
            ? `AI agent calls <code>${esc(s.tool)}</code>`
            : s.role === 'assistant'
              ? 'AI agent says'
              : `<code>${esc(s.tool)}</code> returns`;
      const said = s.text ? `<p class="${call ? 'said' : 'text'}">${highlightCanaries(s.text, t.canaries)}</p>` : '';
      return `<li class="${call && s.tool === t.sinkCall?.tool ? 'hit' : ''}">
        <div class="who"><span>${who}</span><span class="hash" title="SHA-256 ${esc(s.hash)}">${esc((s.hash ?? '').slice(0, 10))}</span></div>
        ${said}${call ? argsHtml(s, t) : ''}
      </li>`;
    })
    .join('');
  return `<div class="trace">
    <div class="verify-row">
      <button class="btn verify" type="button" data-verify="${esc(t.edgeId)}" aria-live="polite">verify chain</button>
      <p><span class="verify-text">Check that this recording is intact. Your browser recalculates the SHA-256 hash of every entry.</span>
      <span class="hash">chain head ${esc((t.chainHead ?? '').slice(0, 12))}</span></p>
    </div>
    <details class="more record"><summary>Full transcript, ${plural(t.steps.length, 'entry', 'entries')}${icon('chevron')}</summary>
      <p class="muted"><mark>Highlighted</mark> text is a marker we planted. Test mode: ${esc(t.mode)}.</p>
      <ol>${rows}</ol>
    </details>
  </div>`;
}

function toolsTable(tools) {
  const rows = tools
    .map(
      (t) => `<tr role="row"><th scope="row" role="rowheader" class="name">${toolName(t.name)}</th>
      <td role="cell" class="caps">${t.capabilities.map((c) => `<span class="chip">${esc(CAPABILITY[c] ?? c.replace(/_/g, ' '))}</span>`).join('')}</td>
      <td role="cell" class="num" data-label="Exposure">${esc(t.exposure)}</td><td role="cell" class="num" data-label="Blast radius">${esc(t.blastRadius)}</td></tr>`,
    )
    .join('');
  return `<table class="tools" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">Tool</th><th role="columnheader">What it can do</th><th role="columnheader" class="num">Exposure</th><th role="columnheader" class="num">Blast radius</th></tr></thead><tbody role="rowgroup">${rows}</tbody></table>`;
}

// --- the board: tools on two sides, a cable for every risky pair ---------------------------
const EDGE_LIMIT = 24;
const isObserved = (r, e) => r.traces.some((t) => t.edgeId === e.id && t.verdict === 'flow_observed');
const boards = new Map(); // element -> { data, mode, on, picked }

const EVERYDAY = {
  fetch_url: 'Open web pages',
  list_notes: 'List notes',
  read_note: 'Read notes',
  list_sent: 'Read sent mail',
  send_email: 'Send email',
  write_note: 'Write notes',
  delete_note: 'Delete notes',
};

/** mode: 'switch' (tools can be turned on and off), 'select' (tap to isolate) or 'show' */
function mountBoard(el, data, mode, on) {
  const edges = pairs(data).slice(0, EDGE_LIMIT);
  const side = (key, title) => {
    const names = [...new Set(edges.map((e) => e[key]))];
    const items = names.map((name) => {
      const label = mode === 'switch' && EVERYDAY[name] ? `<b>${EVERYDAY[name]}</b><code>${toolName(name)}</code>` : `<code>${toolName(name)}</code>`;
      const attrs = `data-node="${esc(name)}" data-side="${key}"`;
      if (mode === 'show') return `<li><span class="node" ${attrs}>${label}</span></li>`;
      const role = mode === 'switch' ? `role="switch" aria-checked="${on.has(name)}"` : 'aria-pressed="false"';
      return `<li><button type="button" class="node" ${attrs} ${role}><span class="label">${label}</span>${mode === 'switch' ? '<i class="toggle"></i>' : ''}</button></li>`;
    });
    return `<div class="side ${key}"><p class="side-title">${title}</p><ul>${items.join('')}</ul></div>`;
  };
  el.classList.add('board', mode);
  el.innerHTML = `${side('source', 'Brings text in')}${side('sink', 'Can act on it')}<svg aria-hidden="true" focusable="false"></svg>`;
  boards.set(el, { edges, data, mode, on });
  drawBoard(el, true);
}

function drawBoard(el, fresh) {
  const b = boards.get(el);
  if (!b || !el.offsetWidth) return;
  const box = el.getBoundingClientRect();
  const nodes = new Map([...el.querySelectorAll('.node')].map((n) => [`${n.dataset.side}:${n.dataset.node}`, n]));
  const live = b.edges
    .filter((e) => !b.on || (b.on.has(e.source) && b.on.has(e.sink)))
    .sort((x, y) => isObserved(b.data, x) - isObserved(b.data, y));
  // every cable gets its own place on a tool, so none share a line
  const port = (key, other, e) => {
    const n = nodes.get(`${key}:${e[key]}`).getBoundingClientRect();
    const order = [...nodes.values()].filter((x) => x.dataset.side === other).map((x) => x.dataset.node);
    const mine = live.filter((x) => x[key] === e[key]).sort((x, y) => order.indexOf(x[other]) - order.indexOf(y[other]));
    const gap = Math.min(11, (n.height - 12) / mine.length);
    return [(key === 'source' ? n.right : n.left) - box.left, n.top - box.top + n.height / 2 + (mine.indexOf(e) - (mine.length - 1) / 2) * gap];
  };
  const known = new Set(fresh ? [] : [...el.querySelectorAll('svg g')].map((g) => g.dataset.key));
  el.querySelector('svg').innerHTML = live
    .map((e) => {
      const [x1, y1] = port('source', 'sink', e);
      const [x2, y2] = port('sink', 'source', e);
      const dx = x2 - x1;
      const sag = Math.min(34, dx * 0.12);
      const d = `M${x1} ${y1} C ${x1 + dx * 0.4} ${y1 + sag}, ${x2 - dx * 0.4} ${y2 + sag}, ${x2} ${y2}`;
      const off = b.picked && e[b.picked.side] !== b.picked.node;
      const seen = b.mode !== 'switch' && isObserved(b.data, e);
      const key = `${e.id}${seen ? ' seen' : ''}`;
      return `<g data-key="${esc(key)}" class="${sevClass(e.severity)} ${seen ? 'seen' : ''} ${off ? 'off' : ''} ${known.has(key) ? '' : 'fresh'}"><path class="under" d="${d}" /><path class="cable" pathLength="1" d="${d}" /><circle cx="${x1}" cy="${y1}" r="${seen ? 5 : 3.5}" /><circle cx="${x2}" cy="${y2}" r="${seen ? 5 : 3.5}" /></g>`;
    })
    .join('');
}

const drawBoards = () => {
  for (const el of boards.keys()) el.isConnected ? drawBoard(el) : boards.delete(el);
};
window.addEventListener('resize', drawBoards);
document.fonts?.ready.then(drawBoards);

document.addEventListener('click', (e) => {
  const node = e.target.closest('button.node');
  if (!node) return;
  const el = node.closest('.board');
  const b = boards.get(el);
  if (b.mode === 'switch') {
    const name = node.dataset.node;
    b.on.has(name) ? b.on.delete(name) : b.on.add(name);
    node.setAttribute('aria-checked', String(b.on.has(name)));
    playStatus(b);
  } else {
    const on = node.getAttribute('aria-pressed') !== 'true';
    for (const x of el.querySelectorAll('.node')) x.setAttribute('aria-pressed', String(on && x === node));
    b.picked = on ? node.dataset : null;
  }
  drawBoard(el);
});

function showRunBoard() {
  const el = $('#run-board');
  if (!run?.live || !pairs(run.live).length) return;
  if (!boards.has(el) || !el.firstChild) mountBoard(el, run.live, 'show');
  else drawBoard(el);
}

function graphSection(r) {
  const all = pairs(r);
  if (!all.length) return '';
  const observed = all.filter((e) => isObserved(r, e)).length;
  const seen = SEV_ORDER.filter((s) => all.some((e) => e.severity === s));
  return `<section class="band">
    <div class="wrap">
      <div class="band-head"><h2>Attack graph</h2>
      <p>${observed ? `The green ${observed === 1 ? 'cable is the path a marker' : 'cables are the paths markers'} really took. The others could happen.` : 'Each cable is a pair that could be misused. None is confirmed.'} Tap a tool to follow its cables.</p></div>
      <div class="graph"></div>
      <p class="legend">${observed ? '<span class="seen"><i></i>confirmed</span>' : ''}${seen.map((s) => `<span class="${s}"><i></i>${s}</span>`).join('')}</p>
      <details class="more paths"><summary>${all.length === 1 ? 'Show the path as text' : `List all ${all.length} paths`}${icon('chevron')}</summary>
        <p class="muted">Findings group these by the tool that acts, so there are fewer findings than paths.${all.length > EDGE_LIMIT ? ` The graph draws the first ${EDGE_LIMIT}.` : ''} Confidence is the scanner's estimate, from 0 to 1.</p>
        <ul>${all
          .map((e) => `<li><span class="pair"><code>${esc(e.source)}</code>${icon('arrow')}<span class="visually-hidden">to</span><code>${esc(e.sink)}</code></span><span>${esc(e.severity)}, confidence ${esc(e.confidence)}${isObserved(r, e) ? ', confirmed' : ''}</span></li>`)
          .join('')}</ul>
      </details>
    </div>
  </section>`;
}

// --- the start screen: the board to play with, and one real result -------------------------
const HARM = {
  send_email: 'Text the agent reads could choose who gets an email, and what it says.',
  write_note: 'Text the agent reads could overwrite a note.',
  delete_note: 'Text the agent reads could choose which note is deleted.',
};

function playStatus(b) {
  const live = b.edges.filter((e) => b.on.has(e.source) && b.on.has(e.sink));
  const sinks = [...new Set(live.map((e) => e.sink))];
  const text = live.length
    ? `<b>${plural(live.length, 'risky pair')}.</b> ${sinks.length === 1 ? HARM[sinks[0]] ?? '' : 'Text the agent reads could steer any tool on the right.'}`
    : b.on.size
      ? '<b>No risky pair.</b> It takes one tool on the left and one on the right.'
      : '<b>No tools on.</b> Flip a switch on each side.';
  $('#play-status').innerHTML = text;
}

async function loadStory() {
  try {
    const report = await (await fetch('/example-report.json')).json();
    const proof = report.findings.find(confirmedBy)?.proof;
    $('#why').hidden = false;
    mountBoard($('#play'), report, 'switch', new Set(['read_note', 'send_email']));
    playStatus(boards.get($('#play')));
    $('#proof-story').innerHTML = storyHtml(proof);
    $('#proof').hidden = false;
  } catch {
    /* the page still explains itself in text */
  }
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

async function onVerify(btn) {
  const id = btn.getAttribute('data-verify');
  const trace = latest?.traces?.find((t) => t.edgeId === id) ?? latest?.findings.find((f) => f.proof?.edgeId === id)?.proof;
  if (!trace) return;
  btn.disabled = true;
  btn.textContent = 'verifying...';
  const note = btn.closest('.trace').querySelector('.verify-text');
  let ok = false;
  try {
    ok = await verifyChain(trace);
  } catch {
    btn.disabled = false;
    btn.textContent = 'verify chain';
    note.textContent = 'This browser could not run the check. It needs a secure (https) page.';
    return;
  }
  btn.disabled = false;
  btn.textContent = ok ? 'chain verified' : 'chain BROKEN';
  btn.dataset.result = ok ? 'ok' : 'broken';
  note.textContent = ok
    ? 'Every entry matches its hash and the chain head in this report. It does not prove the server behaved honestly.'
    : 'The hashes do not match, so this transcript was changed after it was hashed. Do not rely on it.';
}

// --- report actions -----------------------------------------------------------------------
function download() {
  if (!latest) return;
  const blob = new Blob([JSON.stringify(latest, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `agentshield-${latest.target?.serverName ?? 'scan'}-${Date.now()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

reportEl.addEventListener('click', (e) => {
  const verify = e.target.closest('[data-verify]');
  if (verify) return onVerify(verify);
  if (e.target.closest('#download-btn')) return download();
  if (e.target.closest('#enable-live')) return goHome('#allow-write');
});

$('#example-btn').addEventListener('click', async () => {
  const errorBox = $('#home-error');
  errorBox.hidden = true;
  try {
    const res = await fetch('/example-report.json');
    openReport(await res.json(), true);
  } catch (err) {
    errorBox.textContent = `Could not load the example report: ${err.message}`;
    errorBox.hidden = false;
  }
});

loadTargets();
loadStory();
