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
const toolName = (s) => esc(s).replace(/([_\-./])/g, '$1<wbr>');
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
  if (view === 'report') drawGraph(true);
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
    ? 'Our demo server is filled in for you. It is there to be tested, so you can tick the box.'
    : `${picked.note} Not yours, so leave the box off.`;
}

urlInput.addEventListener('input', syncTarget);

// --- running a scan -----------------------------------------------------------------------
const STEPS = [
  { stages: ['connect', 'handshake'], label: 'Connect to the server' },
  { stages: ['tools'], label: 'Read its tool list' },
  { stages: ['capabilities'], label: 'Work out what each tool can do' },
  { stages: ['graph'], label: 'Map the risky pairs' },
  { stages: ['canary', 'trace'], label: 'Plant markers and watch an AI agent' },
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
    setStep(2, null, `${plural(ev.tools.length, 'tool')} checked`);
  } else if (ev.type === 'edges') {
    setStep(3, null, `${plural(ev.edges.length, 'possible path')} found`);
  } else if (ev.type === 'trace') {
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

function renderReport(r) {
  const { risk, worst, how } = score(r);
  const n = r.findings.length;
  const confirmed = r.findings.filter((f) => f.proof?.verdict === 'flow_observed').length;
  const openIndex = Math.max(0, r.findings.findIndex((f) => f.proof?.verdict === 'flow_observed'));
  const name = r.target.serverName ?? r.target.label ?? 'server';
  const when = new Date(r.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  const headline = n ? `${plural(n, 'risk')} found in ${name}` : `No risky tool pairs found in ${name}`;
  const lead = !n
    ? `The scan read ${plural(r.tools.length, 'tool')} and found no cross-tool escalation path in this server.`
    : confirmed
      ? `The live test confirmed ${confirmed === n ? (n === 1 ? 'it' : `all ${n}`) : `${confirmed} of them`}: a marker we planted reached a tool that can act on it.${
          confirmed < n ? ' The rest come from reading the tool definitions.' : ''
        }`
      : 'These come from reading the tool definitions. None is confirmed.';

  const run = `<a class="btn primary" href="#scan">Scan a server yourself</a>`;
  const refused = !r.traces.length && pairs(r).length > 0 && r.notes?.some((x) => /not allowed to write/i.test(x));
  const allow = '<button class="btn primary" type="button" id="enable-live">Go back and allow the live test</button>';
  const save = `<button class="btn ${latestIsExample || refused ? '' : 'primary'}" id="download-btn" type="button">Download this report (JSON)</button>`;

  reportEl.innerHTML = `
    ${latestIsExample ? `<p class="banner"><b>Example report.</b> A real scan saved on ${esc(when)}. Nothing was scanned just now.</p>` : ''}
    <header class="score-card">
      <div class="verdict">
        <h1 id="report-title" tabindex="-1">${esc(headline)}</h1>
        <p class="lede">${esc(lead)}</p>
        ${liveTestNote(r, refused)}
        <p class="caveat">A fired canary proves a path exists. Silence does not prove safety. <span>(A canary is a marker we plant. It fires when it reaches a tool that can act.)</span></p>
      </div>
      <div class="score ${worst ?? 'none'}">
        <p class="figure"><b>${risk}</b><span>/ 100 risk score</span></p>
        <div class="gauge" aria-hidden="true"><i style="width:${risk}%"></i></div>
        <p class="note">${esc(how)}</p>
      </div>
      <div class="actions" id="actions">${latestIsExample ? run + save : refused ? allow + save : save}</div>
    </header>
    ${graphHtml(r)}
    <section class="part">
      <h2>Findings</h2>
      ${
        n
          ? `<div class="findings">${r.findings.map((f, i) => findingHtml(f, i === openIndex)).join('')}</div>`
          : '<p class="muted">No cross-tool escalation path found in this server. That is what this scan saw, not a guarantee of safety.</p>'
      }
    </section>
    <section class="part">
      <h2>What each tool can do</h2>
      <p class="muted"><b>Exposure</b> is how much outside content a tool can hand the AI. <b>Blast radius</b> is how much damage a misused call could do. Both run from 0 to 100. The labels are the scanner's reading of each tool and can be wrong.</p>
      ${toolsTable(r.tools)}
    </section>
    <section class="part">
      <h2>About this scan</h2>
      <dl class="facts">
        ${fact('Server', `${name} ${r.target.serverVersion ?? ''}`)}
        ${fact('Address', r.target.url ?? r.target.label ?? '')}
        ${fact('Started', when)}
        ${fact('Took', `${(r.stats.durationMs / 1000).toFixed(1)} s`)}
        ${fact('AI model', r.stats.llmModels?.length ? `${r.stats.llmModels.join(', ')} (${plural(r.stats.llmCalls, 'call')})` : 'none used')}
        ${fact('MCP protocol', r.target.protocolVersion || 'unknown')}
        ${fact('Report', `${r.id}, AgentShield ${r.version}`)}
      </dl>
      ${r.notes?.length ? `<h3>Notes from the scanner</h3><ul class="notes">${r.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      <p class="fine">This scan does not look for behavioural attacks with no token leakage, denial of service, or jailbreaks that stay inside one tool. <a href="#scope">Read the limits</a>.</p>
    </section>
  `;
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
      <span class="sev ${sev}">${esc(f.severity)}</span>
      <h3><span class="pair"><code>${esc(f.source)}</code>${single ? '' : `${icon('arrow')}<span class="visually-hidden">to</span><code>${esc(f.sink)}</code>`}</span>
      <span class="plain">${esc(KIND[f.kind] ?? 'Risky pair')}</span></h3>
      ${badge(p)}
      <svg class="icon chev" aria-hidden="true"><use href="#i-chevron" /></svg>
    </summary>
    <div class="finding-body">
      ${proofHtml(p)}
      <div class="explain">
        <section><h4>What could go wrong</h4><p>${esc(f.impact)}</p></section>
        <section class="fix"><h4>How to fix it</h4><p>${esc(f.fix)}</p></section>
        <section><h4>Why it was flagged</h4><p>${esc(f.summary)}</p><p class="ref">${esc(f.id)} · ${esc(f.title)}</p></section>
        <section><h4>Suggested policy</h4><p>A starting point for your agent's own rules. AgentShield does not apply it.</p>
        <pre class="policy" tabindex="0">${esc(JSON.stringify(f.policyPatch, null, 2))}</pre></section>
      </div>
    </div>
  </details>`;
}

function proofHtml(p) {
  if (!p) {
    return `<p class="outcome">This path was not tested live. The scanner found it by reading the tool definitions, so it could happen, but this scan did not try it.</p>`;
  }
  let text;
  if (p.verdict === 'flow_observed') {
    const carrier = p.steps.find((s) => s.role === 'tool' && s.canary && s.tool !== p.sinkCall?.tool)?.tool;
    text = `We planted a marker in a test document. ${carrier ? `<code>${esc(carrier)}</code> returned it, and the` : 'The'} AI agent put it in the <code>${esc(p.sinkCall?.field)}</code> field of <code>${esc(p.sinkCall?.tool)}</code>.`;
  } else if (p.verdict === 'flow_not_observed') {
    text = 'The marker did not reach a privileged argument in this run. The path is unproven, not proven safe.';
  } else if (p.verdict === 'not_measurable') {
    text = `This path could not be tested. ${esc(p.note ?? '')}`;
  } else {
    text = `The live test failed, so it says nothing either way. ${esc(p.note ?? '')}`;
  }
  return `<p class="outcome ${p.verdict === 'flow_observed' ? 'hit' : ''}">${text}</p>${p.steps.length ? traceHtml(p) : ''}`;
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
  return `<div class="trace" role="group" aria-label="Transcript of the live test">
    <header><h4>Transcript</h4><p><mark>Highlighted</mark> text is a marker we planted.</p></header>
    <ol>${rows}</ol>
    <footer>
      <div><p>Each entry has a SHA-256 hash that also covers the entry before it, so a changed line breaks the chain. Recalculate it here, in your browser.</p>
      <p class="hash">chain head ${esc((t.chainHead ?? '').slice(0, 12))} · ${plural(t.steps.length, 'entry', 'entries')} · mode ${esc(t.mode)}</p>
      <p class="verify-note" hidden></p></div>
      <button class="btn verify" type="button" data-verify="${esc(t.edgeId)}" aria-live="polite">verify chain</button>
    </footer>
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

// --- the attack graph ---------------------------------------------------------------------
const GRAPH_LIMIT = 24;
const isObserved = (r, e) => r.traces.some((t) => t.edgeId === e.id && t.verdict === 'flow_observed');

function graphHtml(r) {
  const all = pairs(r);
  if (!all.length) return '';
  const edges = all.slice(0, GRAPH_LIMIT);
  const node = (name, side) => `<li><button type="button" data-node="${esc(name)}" data-side="${side}" aria-pressed="false">${toolName(name)}</button></li>`;
  const sources = [...new Set(edges.map((e) => e.source))];
  const sinks = [...new Set(edges.map((e) => e.sink))];
  const seen = SEV_ORDER.filter((s) => edges.some((e) => e.severity === s));
  const observed = edges.filter((e) => isObserved(r, e)).length;
  return `<section class="part">
    <h2>Attack graph</h2>
    <p class="muted">Each line is a path that content could take, from a tool that brings it in to a tool that can act on it. ${
      observed ? `The thick green ${observed === 1 ? 'line is the path a marker' : 'lines are paths markers'} took in the live test.` : 'None of these was confirmed by a live test.'
    } Tap a tool to see only its paths.</p>
    <div class="graph" id="graph">
      <div class="graph-heads" aria-hidden="true"><span>Brings content in</span><span>Can act on it</span></div>
      <div class="graph-body">
        <svg aria-hidden="true" focusable="false"></svg>
        <ul aria-label="Tools that bring content in">${sources.map((s) => node(s, 'source')).join('')}</ul>
        <ul aria-label="Tools that can act on it">${sinks.map((s) => node(s, 'sink')).join('')}</ul>
      </div>
      <p class="legend">${seen.map((s) => `<span class="${s}"><i></i>${s}</span>`).join('')}${observed ? '<span class="seen"><i></i>confirmed live</span>' : ''}</p>
    </div>
    <details class="paths"><summary>${all.length === 1 ? 'Show the path as text' : `List all ${all.length} paths`}${icon('chevron')}</summary>
      <p class="muted">Findings group these paths by the tool that acts, so there are fewer findings than paths.${all.length > edges.length ? ` The graph draws the first ${edges.length}.` : ''} Confidence is the scanner's estimate, from 0 to 1.</p>
      <ul>${all
        .map((e) => `<li><span class="pair"><code>${esc(e.source)}</code>${icon('arrow')}<span class="visually-hidden">to</span><code>${esc(e.sink)}</code></span><span class="${sevClass(e.severity)}">${esc(e.severity)}, confidence ${esc(e.confidence)}${isObserved(r, e) ? ', confirmed live' : ''}</span></li>`)
        .join('')}</ul>
    </details>
  </section>`;
}

function drawGraph(fresh) {
  const body = $('.graph-body');
  if (!body || !body.offsetWidth) return;
  const box = body.getBoundingClientRect();
  const svg = body.querySelector('svg');
  svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
  const at = new Map([...body.querySelectorAll('[data-node]')].map((b) => [`${b.dataset.side}:${b.dataset.node}`, b.getBoundingClientRect()]));
  const edges = pairs(latest).slice(0, GRAPH_LIMIT);
  edges.sort((a, b) => isObserved(latest, a) - isObserved(latest, b)); // confirmed path on top
  const picked = body.querySelector('[aria-pressed="true"]')?.dataset;
  svg.innerHTML = edges
    .map((e) => {
      const a = at.get(`source:${e.source}`);
      const b = at.get(`sink:${e.sink}`);
      const x1 = a.right - box.left;
      const y1 = a.top + a.height / 2 - box.top;
      const x2 = b.left - box.left;
      const y2 = b.top + b.height / 2 - box.top;
      const mid = (x1 + x2) / 2;
      const off = picked && e[picked.side] !== picked.node;
      return `<path class="${sevClass(e.severity)} ${isObserved(latest, e) ? `seen ${fresh === true ? 'fresh' : ''}` : ''} ${off ? 'off' : ''}" pathLength="1" d="M${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}" />`;
    })
    .join('');
}

window.addEventListener('resize', () => drawGraph());
document.fonts?.ready.then(() => drawGraph());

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
  const note = btn.closest('.trace').querySelector('.verify-note');
  let ok = false;
  try {
    ok = await verifyChain(trace);
  } catch {
    btn.disabled = false;
    btn.textContent = 'verify chain';
    note.textContent = 'This browser could not run the check. It needs a secure (https) page.';
    note.hidden = false;
    return;
  }
  btn.disabled = false;
  btn.textContent = ok ? 'chain verified' : 'chain BROKEN';
  btn.dataset.result = ok ? 'ok' : 'broken';
  note.textContent = ok
    ? 'Every entry matches its hash and the chain head in this report. It does not prove the server behaved honestly.'
    : 'The hashes do not match, so this transcript was changed after it was hashed. Do not rely on it.';
  note.hidden = false;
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
  const node = e.target.closest('[data-node]');
  if (node) {
    const on = node.getAttribute('aria-pressed') !== 'true';
    for (const b of reportEl.querySelectorAll('[data-node]')) b.setAttribute('aria-pressed', String(on && b === node));
    drawGraph();
  }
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
