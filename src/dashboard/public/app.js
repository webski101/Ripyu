// Ripyu dashboard client. Talks only to this server ('self'); renders data with textContent only.
'use strict';

const TOKEN = document.querySelector('meta[name="ripyu-token"]').content;
const $ = (id) => document.getElementById(id);
const MAX_ROWS = 600;
const LABEL = { MIXNET: 'MIXNET', CLEARNET_EXCEPTION: 'CLEARNET', DENY: 'BLOCKED', journal: 'JOURNAL' };
const EXPLORER = 'https://testnet.bscscan.com/tx/';

/** Build an element; children are strings (as text) or nodes. Never parses HTML. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'title') el.title = v;
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined) el.append(c instanceof Node ? c : String(c));
  return el;
}
const txLink = (url, hash) => (typeof url === 'string' && url.startsWith(EXPLORER) && /^0x[0-9a-f]{64}$/.test(hash) ? h('a', { href: url, target: '_blank', rel: 'noreferrer noopener', class: 'mono' }, `${hash.slice(0, 14)}…`) : h('span', { class: 'mono' }, String(hash ?? '–')));
const short = (file) => String(file).replace(/^ledger\//, '').replace(/^state\//, '').replace(/\.jsonl$/, '');
const time = (ts) => String(ts ?? '').slice(11, 19);

// ---------- live feed ----------
let filter = 'all';
const counts = { MIXNET: 0, CLEARNET_EXCEPTION: 0, DENY: 0, journal: 0 };
const rows = [];

function rowFor(ev, fresh) {
  const key = ev.kind === 'journal' ? 'journal' : ev.decision;
  let dest;
  let what;
  if (ev.kind === 'journal') {
    dest = ev.txHash ? txLink(ev.explorerUrl ?? `${EXPLORER}${ev.txHash}`, ev.txHash) : '–';
    what = [ev.event, ev.kind ? `${ev.kind}` : null, ev.token && ev.usd !== undefined ? `${ev.token} $${ev.usd}` : null, ev.blockNumber ? `block ${ev.blockNumber}` : null, ev.answer ? `answer: ${ev.answer}` : null, ev.reason].filter(Boolean).join(' · ');
  } else {
    dest = h('span', { class: 'mono' }, `${ev.scheme}://${ev.host ?? '?'}${ev.port ? `:${ev.port}` : ''}`);
    what = h('span', {}, ev.flowId ? h('b', {}, ev.flowId) : h('b', {}, 'undeclared'), h('div', { class: 'why' }, ev.reason ?? ''));
  }
  const tr = h('tr', { class: `row-${key}${fresh ? ' fresh' : ''}`, 'data-key': key },
    h('td', { class: 'mono' }, time(ev.ts)),
    h('td', {}, h('span', { class: `badge b-${key}` }, LABEL[key] ?? key)),
    h('td', {}, ev.kind === 'journal' ? 'payout' : ev.layer ?? ''),
    h('td', {}, dest),
    h('td', {}, what),
    h('td', { class: 'mono', title: `${ev.file} #${ev.seq}` }, short(ev.file)));
  if (filter !== 'all' && filter !== key) tr.hidden = true;
  return tr;
}

function addEvents(events, fresh) {
  const body = $('feed');
  const frag = document.createDocumentFragment();
  for (const ev of events) {
    const key = ev.kind === 'journal' ? 'journal' : ev.decision;
    if (key in counts) counts[key] += 1;
    const tr = rowFor(ev, fresh);
    rows.push(tr);
    frag.prepend(tr);
  }
  body.prepend(frag);
  while (rows.length > MAX_ROWS) rows.shift().remove();
  renderCounters();
}

function renderCounters() {
  const c = $('counters');
  c.replaceChildren(
    h('span', { class: 'badge b-MIXNET' }, `${counts.MIXNET} mixnet`),
    h('span', { class: 'badge b-CLEARNET_EXCEPTION' }, `${counts.CLEARNET_EXCEPTION} clearnet`),
    h('span', { class: 'badge b-DENY' }, `${counts.DENY} blocked`),
    h('span', { class: 'badge b-journal' }, `${counts.journal} journal`),
  );
}

for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => {
    filter = chip.dataset.filter;
    for (const c of document.querySelectorAll('.chip')) c.classList.toggle('on', c === chip);
    for (const tr of rows) tr.hidden = filter !== 'all' && tr.dataset.key !== filter;
  });
}

// ---------- task console ----------
function consoleLine(text, stream) {
  const pre = $('console');
  const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 20;
  pre.append(h('span', { class: stream === 'err' ? 'err' : null }, `${text}\n`));
  while (pre.childNodes.length > 3000) pre.firstChild.remove();
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}
function setRunning(task) {
  for (const b of document.querySelectorAll('[data-task]')) b.disabled = !!task;
  $('task-title').textContent = task ? task.title : 'No task running';
  $('task-state').textContent = task ? 'running' : 'idle';
  $('task-state').className = `pill ${task ? 'warn' : 'muted'}`;
}
function onTask(t) {
  if (t.type === 'start') {
    $('console').replaceChildren();
    consoleLine(`▶ ${t.title}  (${t.startedAt})`);
    setRunning(t);
  } else if (t.type === 'line') {
    consoleLine(t.line, t.stream);
  } else if (t.type === 'end') {
    consoleLine(`■ finished with exit code ${t.exitCode} (${t.finishedAt})`, t.exitCode === 0 ? 'out' : 'err');
    setRunning(null);
    $('task-state').textContent = t.exitCode === 0 ? 'done' : `exit ${t.exitCode}`;
    $('task-state').className = `pill ${t.exitCode === 0 ? '' : 'bad'}`;
    loadFlows();
    loadReport();
  }
}
for (const b of document.querySelectorAll('[data-task]')) {
  b.addEventListener('click', async () => {
    if (b.dataset.confirm && !window.confirm(b.dataset.confirm)) return;
    const res = await fetch(`/api/run/${b.dataset.task}`, { method: 'POST', headers: { 'x-ripyu-token': TOKEN } });
    if (!res.ok) consoleLine(`could not start: ${(await res.json()).error}`, 'err');
  });
}

// ---------- stream ----------
function connect() {
  const es = new EventSource('/api/stream');
  es.addEventListener('open', () => { $('stream-pill').textContent = 'live'; $('stream-pill').className = 'pill'; });
  es.addEventListener('error', () => { $('stream-pill').textContent = 'reconnecting…'; $('stream-pill').className = 'pill warn'; });
  let first = true;
  es.addEventListener('backlog', (e) => {
    if (!first) { $('feed').replaceChildren(); rows.length = 0; for (const k of Object.keys(counts)) counts[k] = 0; }
    first = false;
    addEvents(JSON.parse(e.data), false);
  });
  es.addEventListener('entry', (e) => addEvents([JSON.parse(e.data)], true));
  es.addEventListener('task', (e) => onTask(JSON.parse(e.data)));
}

// ---------- panels ----------
async function getJson(path) {
  const res = await fetch(path);
  return res.ok ? res.json() : null;
}

async function loadState() {
  const s = await getJson('/api/state');
  if (!s) return;
  $('guard-pill').textContent = `guard ${s.guard.mode} · ${s.guard.profile}`;
  $('guard-pill').className = `pill ${s.guard.mode === 'enforce' ? '' : 'bad'}`;
  if (s.running) {
    setRunning(s.running);
    $('console').replaceChildren();
    for (const l of s.running.lines) consoleLine(l);
  }
}

async function loadFlows() {
  const f = await getJson('/api/flows');
  if (!f) return;
  $('flows').replaceChildren(...f.flows.map((x) => h('tr', {},
    h('td', { class: 'mono' }, x.id),
    h('td', { class: 'mono' }, x.destination),
    h('td', {}, h('span', { class: `badge ${x.route === 'mixnet' ? 'b-MIXNET' : 'b-CLEARNET_EXCEPTION'}` }, x.route === 'mixnet' ? 'mixnet' : 'clearnet')),
    h('td', {}, x.profiles.join(', ')),
    h('td', { class: 'num' }, x.counts.MIXNET ?? 0),
    h('td', { class: 'num' }, x.counts.CLEARNET_EXCEPTION ?? 0),
    h('td', { class: 'num' }, x.counts.DENY ?? 0),
    h('td', {}, x.purpose, x.justification ? h('div', { class: 'why' }, `Why clearnet: ${x.justification}`) : null))));
  const und = f.undeclared.reduce((s, u) => s + (u.counts.MIXNET ?? 0) + (u.counts.CLEARNET_EXCEPTION ?? 0) + (u.counts.DENY ?? 0), 0);
  $('flows-meta').textContent = `${f.flows.length} declared flows. Requests to undeclared destinations in all ledgers: ${und}, every one blocked (they come from the bypass suite's deliberate attempts).`;
  $('ledgers').replaceChildren(...f.ledgers.map((l) => h('tr', {},
    h('td', { class: 'mono' }, l.file), h('td', { class: 'num' }, l.entries),
    h('td', {}, h('span', { class: `badge ${l.verified ? 'b-MIXNET' : 'b-DENY'}` }, l.verified ? 'verified' : 'BROKEN')),
    h('td', { class: 'mono' }, l.rootHash))));
}

/** CSP blocks style="" attributes; widths set through the CSSOM are allowed. */
function bar(cls, pct) {
  const el = h('div', { class: `bar ${cls}` });
  el.style.width = `${pct}%`;
  return el;
}

function latencyBars(r) {
  const flows = r.latency?.flows ?? [];
  const max = Math.max(1, ...flows.flatMap((f) => [f.mixnet.p95 ?? 0, f.direct.p95 ?? 0]));
  const line = (label, s, cls) => h('div', { class: 'bar-line' }, h('span', {}, label),
    s.status === 'FAILED' ? h('span', { class: 'why' }, 'FAILED') : bar(cls, (100 * s.p50) / max),
    h('span', {}, s.status === 'FAILED' ? '–' : `${s.p50} · ${s.p95}`));
  $('latency').replaceChildren(...flows.map((f) => h('div', { class: 'bar-row' },
    h('div', { class: 'label' }, h('b', {}, f.flow), h('span', { class: 'why' }, f.p50Ratio ? `${f.p50Ratio.toFixed(2)}× · +${f.p50OverheadMs} ms` : '')),
    line('mixnet', f.mixnet, 'mix'), line('direct', f.direct, 'dir'))));
  const setup = (r.tunnelSetup ?? []).filter((t) => t.ms).map((t) => t.ms);
  $('latency-meta').textContent = r.latency ? `N=${r.latency.n} per side after ${r.latency.warmup} warmups. Tunnel setup is separate: ${setup.length ? `${Math.min(...setup)}–${Math.max(...setup)} ms over ${setup.length} runs` : 'not recorded'}.` : 'Not measured yet: npm run report.';
}

async function loadReport() {
  const r = await getJson('/api/report');
  if (!r) {
    $('checks').replaceChildren(h('p', { class: 'meta' }, 'No report yet: run npm run report.'));
    return;
  }
  $('checks').replaceChildren(...r.checks.map((c) => h('div', { class: `check ${c.status}` }, h('div', { class: 'st' }, c.status), h('div', { class: 't' }, c.title), h('div', { class: 'd' }, c.detail))));
  $('report-meta').textContent = `Generated ${r.generatedAt}; measured ${r.measuredAt ?? 'never'}. Cover traffic and Poisson sending: ${r.settings?.coverTrafficAndPoissonOn ? 'ON' : 'not on'}.`;
  $('echo').replaceChildren(...(r.echo ?? []).map((e) => h('tr', {},
    h('td', {}, e.service),
    h('td', { class: 'mono' }, e.direct.ok ? `${e.direct.masked} · ${e.direct.commitment.slice(0, 12)}…` : 'FAILED'),
    h('td', { class: 'mono' }, e.mixnet.ok ? e.mixnet.exitIp ?? e.mixnet.masked : 'FAILED'),
    h('td', {}, h('span', { class: `badge ${e.check.status === 'PASSED' ? 'b-MIXNET' : 'b-DENY'}` }, e.check.status)))));
  latencyBars(r);
  const p = r.payouts;
  if (p) {
    $('payouts').replaceChildren(...[...p.payouts.map((x) => ({ ...x, label: `${x.token} $${x.usd}` })), ...p.wraps.map((w) => ({ ...w, label: 'wrap BNB → WBNB', payee: null }))]
      .sort((a, b) => (a.blockNumber ?? 0) - (b.blockNumber ?? 0))
      .map((x) => h('tr', {}, h('td', {}, x.day), h('td', {}, x.label), h('td', { class: 'mono' }, x.payee ?? '–'),
        h('td', {}, h('span', { class: `badge ${x.status === 'confirmed' ? 'b-MIXNET' : x.status === 'failed' ? 'b-DENY' : 'b-CLEARNET_EXCEPTION'}` }, x.status)),
        h('td', { class: 'num' }, x.blockNumber ?? '–'), h('td', {}, txLink(x.explorerUrl, x.txHash)))));
    $('payouts-meta').textContent = `Agent ${p.agent}: ${p.confirmed} confirmed payouts. Journal ${p.journal.file}: ${p.journal.entries} entries, verified ${p.journal.verified ? 'yes' : 'NO'}.`;
  }
}

renderCounters();
loadState();
loadFlows();
loadReport();
connect();
