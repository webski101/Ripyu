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
/** A table cell that carries its column name, for the stacked mobile layout. */
const td = (label, attrs, ...children) => h('td', { 'data-label': label, ...attrs }, ...children);
const tag = (cls, text) => h('span', { class: `tag ${cls}` }, text);
const shortAddr = (a) => (typeof a === 'string' && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : String(a ?? '–'));
const txLink = (url, hash) => (typeof url === 'string' && url.startsWith(EXPLORER) && /^0x[0-9a-f]{64}$/.test(hash)
  ? h('a', { href: url, target: '_blank', rel: 'noreferrer noopener', class: 'mono', title: hash }, `${hash.slice(0, 10)}…${hash.slice(-6)} ↗`)
  : h('span', { class: 'mono' }, String(hash ?? '–')));
/** Host name with optional line breaks after each dot, so long hosts wrap at a dot. */
function hostNode(host) {
  const span = h('span', { class: 'mono dest' });
  String(host ?? '?').split('.').forEach((part, i, all) => {
    span.append(part + (i < all.length - 1 ? '.' : ''));
    if (i < all.length - 1) span.append(document.createElement('wbr'));
  });
  return span;
}
const short = (file) => String(file).replace(/^ledger\//, '').replace(/^state\//, '').replace(/\.jsonl$/, '');
const time = (ts) => String(ts ?? '').slice(11, 19);
/** Exact decimal string of a wei amount (no float rounding). */
function formatWei(wei) {
  try {
    const w = BigInt(wei);
    const whole = w / 10n ** 18n;
    const frac = (w % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
    return frac ? `${whole}.${frac}` : `${whole}`;
  } catch {
    return '–';
  }
}
const usd = (n) => (typeof n === 'number' ? `$${n.toFixed(2)}` : '–');

// ---------- external-request counter (the browser's own Resource Timing) ----------
const external = new Set();
let seen = 0;
function renderExternal() {
  const el = $('ext-count');
  el.textContent = `Requests from this page to anything outside 127.0.0.1: ${external.size} (counted live by your browser over ${seen} requests)`;
  el.className = `hero-note ${external.size === 0 ? 'ok' : 'bad'}`;
}
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      seen += 1;
      try {
        if (new URL(e.name).origin !== location.origin) external.add(e.name);
      } catch { /* not a URL */ }
    }
    renderExternal();
  }).observe({ type: 'resource', buffered: true });
} catch { /* very old browser: leave the counting note */ }

// ---------- live feed ----------
let filter = 'all';
const counts = { all: 0, MIXNET: 0, CLEARNET_EXCEPTION: 0, DENY: 0, journal: 0 };
const rows = [];

function rowFor(ev, fresh) {
  const key = ev.kind === 'journal' ? 'journal' : ev.decision;
  let dest;
  let what;
  if (ev.kind === 'journal') {
    dest = ev.txHash ? txLink(ev.explorerUrl ?? `${EXPLORER}${ev.txHash}`, ev.txHash) : h('span', { class: 'why' }, '–');
    what = h('div', {}, h('span', { class: 'flowid' }, ev.event ?? 'journal'),
      h('div', { class: 'why' }, [ev.kind, ev.token && ev.usd !== undefined ? `${ev.token} ${usd(ev.usd)}` : null, ev.blockNumber ? `block ${ev.blockNumber}` : null, ev.answer ? `answer ${ev.answer}` : null, ev.reason].filter(Boolean).join(' · ')));
  } else {
    dest = h('div', {}, hostNode(ev.host), h('div', { class: 'why' }, `${ev.scheme}${ev.port ? ` :${ev.port}` : ''} · via ${ev.layer ?? '?'}`));
    what = h('div', {}, h('span', { class: 'flowid' }, ev.flowId ?? 'undeclared'), h('div', { class: 'why' }, ev.reason ?? ''));
  }
  const tr = h('tr', { class: fresh ? 'fresh' : null, 'data-key': key },
    td('Time', { title: `${ev.file} #${ev.seq}` }, h('div', { class: 'mono' }, time(ev.ts)), h('div', { class: 'why ledger-n' }, short(ev.file))),
    td('Decision', {}, tag(`b-${key}`, LABEL[key] ?? key)),
    td('Destination', {}, dest),
    td('Flow', {}, what));
  if (filter !== 'all' && filter !== key) tr.hidden = true;
  return tr;
}

function addEvents(events, fresh) {
  const body = $('feed');
  const frag = document.createDocumentFragment();
  for (const ev of events) {
    const key = ev.kind === 'journal' ? 'journal' : ev.decision;
    if (key in counts) counts[key] += 1;
    counts.all += 1;
    const tr = rowFor(ev, fresh);
    rows.push(tr);
    frag.prepend(tr);
  }
  body.prepend(frag);
  while (rows.length > MAX_ROWS) rows.shift().remove();
  for (const k of Object.keys(counts)) $(`n-${k}`).textContent = String(counts[k]);
}

for (const chip of document.querySelectorAll('.fchip')) {
  chip.addEventListener('click', () => {
    filter = chip.dataset.filter;
    for (const c of document.querySelectorAll('.fchip')) {
      c.classList.toggle('on', c === chip);
      c.setAttribute('aria-pressed', String(c === chip));
    }
    for (const tr of rows) tr.hidden = filter !== 'all' && tr.dataset.key !== filter;
  });
}

// ---------- task console ----------
function consoleLine(text, stream) {
  const pre = $('console');
  const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 20;
  pre.append(h('span', { class: stream === 'err' ? 'err' : stream === 'sys' ? 'sys' : null }, `${text}\n`));
  while (pre.childNodes.length > 3000) pre.firstChild.remove();
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}
function taskState(text, cls) {
  $('task-state').textContent = text;
  $('task-state').className = `tstate ${cls ?? ''}`;
}
function setRunning(task) {
  for (const b of document.querySelectorAll('[data-task]')) b.disabled = !!task;
  $('task-title').textContent = task ? task.title : 'No task running';
  taskState(task ? 'running' : 'idle', task ? 'run' : '');
}
function onTask(t) {
  if (t.type === 'start') {
    $('console').replaceChildren();
    consoleLine(`▶ ${t.title}  (${t.startedAt})`, 'sys');
    setRunning(t);
  } else if (t.type === 'line') {
    consoleLine(t.line, t.stream);
  } else if (t.type === 'end') {
    consoleLine(`■ finished with exit code ${t.exitCode} (${t.finishedAt})`, t.exitCode === 0 ? 'sys' : 'err');
    setRunning(null);
    taskState(t.exitCode === 0 ? 'done' : `exit ${t.exitCode}`, t.exitCode === 0 ? 'ok' : 'bad');
    loadFlows();
    loadReport();
  }
}
for (const b of document.querySelectorAll('[data-task]')) {
  b.addEventListener('click', async () => {
    if (b.dataset.confirm && !window.confirm(b.dataset.confirm)) return;
    if (b.dataset.scroll) $(b.dataset.scroll).scrollIntoView();
    const res = await fetch(`/api/run/${b.dataset.task}`, { method: 'POST', headers: { 'x-ripyu-token': TOKEN } });
    if (!res.ok) consoleLine(`could not start: ${(await res.json()).error}`, 'err');
  });
}

// ---------- stream ----------
function pill(id, text, cls) {
  const el = $(id);
  el.querySelector('.t').textContent = text;
  el.className = `chip-s ${cls}`;
}
function connect() {
  const es = new EventSource('/api/stream');
  es.addEventListener('open', () => pill('stream-pill', 'Live', 'live'));
  es.addEventListener('error', () => pill('stream-pill', 'Reconnecting', 'warn'));
  let first = true;
  es.addEventListener('backlog', (e) => {
    if (!first) {
      $('feed').replaceChildren();
      rows.length = 0;
      for (const k of Object.keys(counts)) counts[k] = 0;
    }
    first = false;
    addEvents(JSON.parse(e.data), false);
  });
  es.addEventListener('entry', (e) => addEvents([JSON.parse(e.data)], true));
  es.addEventListener('task', (e) => onTask(JSON.parse(e.data)));
}

// ---------- data ----------
async function getJson(p) {
  const res = await fetch(p);
  return res.ok ? res.json() : null;
}

async function loadState() {
  const s = await getJson('/api/state');
  if (!s) return;
  pill('guard-pill', `Guard · ${s.guard.mode}`, s.guard.mode === 'enforce' ? 'ok' : 'bad');
  if (s.running) {
    setRunning(s.running);
    $('console').replaceChildren();
    for (const l of s.running.lines) consoleLine(l);
  }
}

async function loadFlows() {
  const f = await getJson('/api/flows');
  if (!f) return;
  const n = (v) => h('span', { class: v ? null : 'zero' }, String(v ?? 0));
  $('flows-rows').replaceChildren(...f.flows.map((x) => h('tr', {},
    td('Flow', {}, h('div', {}, h('div', { class: 'flowid' }, x.id), h('div', { class: 'why mono' }, x.destination))),
    td('Route', {}, tag(x.route === 'mixnet' ? 'b-MIXNET' : 'b-CLEARNET_EXCEPTION', x.route === 'mixnet' ? 'mixnet' : 'clearnet')),
    td('Mixnet', { class: 'num' }, n(x.counts.MIXNET)),
    td('Clearnet', { class: 'num' }, n(x.counts.CLEARNET_EXCEPTION)),
    td('Blocked', { class: 'num' }, n(x.counts.DENY)),
    td('Purpose', {}, h('div', {}, x.purpose, x.justification ? h('details', { class: 'just' }, h('summary', {}, 'Why clearnet'), h('p', {}, x.justification)) : null)))));
  const mix = f.flows.filter((x) => x.route === 'mixnet').length;
  const sum = (c) => (c.MIXNET ?? 0) + (c.CLEARNET_EXCEPTION ?? 0) + (c.DENY ?? 0);
  const und = f.undeclared.reduce((s, u) => s + sum(u.counts), 0);
  const undDenied = f.undeclared.reduce((s, u) => s + (u.counts.DENY ?? 0), 0);
  $('flows-meta').textContent = `${f.flows.length} declared flows: ${mix} over the mixnet, ${f.flows.length - mix} clearnet exceptions, each with a written reason. Requests to undeclared destinations across all ledgers: ${und}, of which ${undDenied} blocked. They are the bypass suite's deliberate attempts.`;

  $('ledgers').replaceChildren(...f.ledgers.map((l) => h('div', { class: 'ledger' },
    h('div', { class: 'lf' }, h('b', {}, l.file.split('/').pop()), tag(l.verified ? 'ok-t' : 'bad-t', l.verified ? 'verified' : 'BROKEN')),
    h('div', { class: 'le' }, `${l.file.split('/')[0]}/ · ${l.entries} entries · root hash`),
    h('div', { class: 'lr', title: l.rootHash ?? '' }, l.rootHash ?? '–'))));
}

function renderHero(r) {
  const b = r.bypass;
  const a = r.appFlows;
  if (b) {
    $('hero-h').replaceChildren(
      'Every request through the mixnet. ',
      h('span', { class: 'hl' }, `${b.blockedAndLogged} of ${b.required} bypasses blocked.`));
  }
  if (a) {
    $('k-undeclared').textContent = String(a.undeclared);
    $('k-undeclared').className = `kv ${a.undeclared === 0 ? 'good' : ''}`;
    $('k-undeclared-s').textContent = `across ${a.appLedgers} application ledgers`;
  }
  if (b) {
    $('k-bypass').replaceChildren(String(b.blockedAndLogged), h('span', { class: 'of' }, `/${b.required}`));
    $('k-bypass').className = `kv ${b.blockedAndLogged === b.required ? 'good' : ''}`;
    $('k-bypass-s').textContent = `guard off (control): ${b.controlLeaked}/${b.required} leaked`;
  }
  const p = r.payouts;
  if (p) {
    $('k-payouts').textContent = String(p.confirmed);
    $('k-payouts').className = 'kv gold';
    $('k-payouts-s').textContent = `${[...new Set(p.payouts.map((x) => x.token))].join(' + ')} on BSC testnet`;
  }
  const flows = (r.latency?.flows ?? []).filter((f) => typeof f.p50Ratio === 'number');
  if (flows.length) {
    const ratios = flows.map((f) => f.p50Ratio);
    const over = flows.map((f) => f.p50OverheadMs);
    $('k-lat').textContent = `${Math.max(...ratios).toFixed(2)}×`;
    $('k-lat-s').textContent = `${Math.min(...ratios).toFixed(2)}–${Math.max(...ratios).toFixed(2)}× over ${flows.length} calls; +${Math.min(...over)} to ${Math.max(...over)} ms`;
  }
  const on = r.settings?.coverTrafficAndPoissonOn;
  $('k-cover').textContent = on ? 'ON' : 'OFF';
  $('k-cover').className = `kv ${on ? 'good' : ''}`;
}

function renderChecks(r) {
  $('checks').replaceChildren(...r.checks.map((c, i) => h('div', { class: `check ${c.status}` },
    h('span', { class: 'n' }, String(i + 1).padStart(2, '0')),
    h('span', { class: 'st' }, c.status),
    h('div', { class: 't' }, c.title),
    h('div', { class: 'd' }, c.detail))));
  const passed = r.checks.filter((c) => c.status === 'PASSED').length;
  $('report-meta').textContent = `${passed} of ${r.checks.length} passed. Measured ${r.measuredAt ?? 'never'}, report built ${r.generatedAt}, from the ledgers in this repository.`;
}

function renderPrivacy(r) {
  const echo = r.echo ?? [];
  const d = echo.find((e) => e.direct.ok);
  const m = echo.find((e) => e.mixnet.ok);
  $('ip-direct').textContent = d ? d.direct.masked : 'FAILED';
  $('ip-commit').textContent = d ? `sha256 commitment: ${d.direct.commitment}` : '';
  $('ip-mix').textContent = m ? (m.mixnet.exitIp ?? m.mixnet.masked) : 'FAILED';
  $('ip-checks').replaceChildren(...echo.map((e) => h('span', { class: 'echo-c' }, tag(e.check.status === 'PASSED' ? 'ok-t' : 'bad-t', e.check.status), ` ${e.service}`)));
  $('exits').replaceChildren(...(r.exitHistory ?? []).map((x) => h('li', {}, h('div', { class: 'ip' }, x.exitIp ?? '–'), h('div', { class: 'run' }, x.run))));
}

function renderBypass(r) {
  const b = r.bypass;
  if (!b) return;
  $('bypass-meta').textContent = `Each attempt ran twice: with the guard enforcing (${b.blockedAndLogged}/${b.required} blocked and logged), and with the guard off as a control (${b.controlLeaked}/${b.required} reached the network), which proves each attempt is a real way out.`;
  $('bypass-rows').replaceChildren(...b.attempts.map((a) => h('tr', {},
    td('#', {}, String(a.n)),
    td('Attempt', {}, a.title),
    td('Layer', {}, h('span', { class: 'layer' }, a.layer)),
    td('Guard on', {}, tag(`b-${a.enforce}`, a.enforce)),
    td('Guard off', {}, tag(`b-${a.control}`, a.control)))));
}

// ---------- latency chart ----------
/** CSP blocks style="" attributes; positions set through the CSSOM are allowed. */
function at(el, prop, pct) {
  el.style[prop] = `${pct}%`;
  return el;
}
function renderLatency(r) {
  const L = r.latency;
  if (!L) {
    $('latency-meta').textContent = 'Not measured yet: npm run report.';
    return;
  }
  const flows = L.flows;
  const peak = Math.max(1, ...flows.flatMap((f) => [f.mixnet.p95 ?? 0, f.direct.p95 ?? 0]));
  const step = peak > 2400 ? 1000 : 500;
  const max = Math.ceil((peak * 1.32) / step) * step;
  const pct = (v) => (100 * v) / max;
  const ticks = [];
  for (let v = 0; v <= max; v += step) ticks.push(v);

  const tip = $('tip');
  const card = tip.parentElement;
  function showTip(track, f, side, s) {
    tip.replaceChildren(h('b', {}, `${f.flow} · ${side === 'mixnet' ? 'through the mixnet' : 'direct'}`),
      ...[['p50', s.p50], ['p95', s.p95], ['min', s.min], ['max', s.max]].map(([k, v]) => h('div', { class: 'r' }, h('span', {}, k), h('span', {}, `${v} ms`))),
      h('div', { class: 'r' }, h('span', {}, 'OK'), h('span', {}, `${s.ok}/${s.n}`)));
    tip.hidden = false;
    const c = card.getBoundingClientRect();
    const t = track.getBoundingClientRect();
    const left = Math.min(t.left - c.left + (t.width * pct(s.p95 ?? 0)) / 100 + 12, c.width - tip.offsetWidth - 8);
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${t.top - c.top - tip.offsetHeight - 8}px`;
  }
  const hide = () => { tip.hidden = true; };

  function track(f, side) {
    const s = f[side];
    const el = h('div', { class: 'track', tabindex: '0', 'aria-label': s.status === 'FAILED' ? `${f.flow} ${side}: FAILED` : `${f.flow} ${side}: p50 ${s.p50} ms, p95 ${s.p95} ms` });
    for (const v of ticks) el.append(at(h('span', { class: 'gridline' }), 'left', pct(v)));
    if (s.status === 'FAILED') {
      el.append(h('span', { class: 'failed' }, `FAILED${s.errors?.[0] ? `: ${s.errors[0]}` : ''}`));
      return el;
    }
    el.append(at(h('div', { class: `bar ${side === 'mixnet' ? 'mix' : 'dir'}` }), 'width', pct(s.p50)));
    const whisker = at(h('div', { class: 'p95-line' }), 'left', pct(s.p50));
    whisker.style.width = `${pct(s.p95) - pct(s.p50)}%`;
    el.append(whisker, at(h('div', { class: 'p95' }), 'left', pct(s.p95)), at(h('span', { class: 'val' }, `${s.p50} ms`, h('span', { class: 'val95' }, ` · p95 ${s.p95}`)), 'left', pct(s.p95)));
    el.addEventListener('mouseenter', () => showTip(el, f, side, s));
    el.addEventListener('focus', () => showTip(el, f, side, s));
    el.addEventListener('mouseleave', hide);
    el.addEventListener('blur', hide);
    return el;
  }
  $('chart').replaceChildren(...flows.map((f) => h('div', { class: 'grp' },
    h('div', { class: 'grp-l' }, h('b', {}, f.flow), h('span', { class: 'over' }, typeof f.p50Ratio === 'number' ? `${f.p50Ratio.toFixed(2)}× · +${f.p50OverheadMs} ms` : 'ratio not available')),
    h('div', { class: 'bars' }, track(f, 'mixnet'), track(f, 'direct')))));
  $('axis').replaceChildren(...ticks.map((v, i) => at(h('span', { class: [i === ticks.length - 1 ? 'last' : '', i % 2 ? 'odd' : ''].join(' ').trim() || null }, i === ticks.length - 1 ? `${v} ms` : String(v)), 'left', pct(v))));

  $('lat-table').replaceChildren(...flows.flatMap((f) => ['mixnet', 'direct'].map((side) => {
    const s = f[side];
    return h('tr', {}, td('Call', { class: 'mono' }, f.flow), td('Route', {}, side),
      ...['p50', 'p95', 'min', 'max'].map((k) => td(k, { class: 'num' }, s.status === 'FAILED' ? 'FAILED' : String(s[k]))),
      td('OK / N', { class: 'num' }, `${s.ok}/${s.n}`));
  })));

  const ok = flows.filter((f) => typeof f.p50OverheadMs === 'number');
  const over = ok.map((f) => f.p50OverheadMs);
  const setup = (r.tunnelSetup ?? []).filter((t) => t.ms).map((t) => t.ms);
  $('latency-meta').textContent = [
    ok.length ? `The mixnet adds ${Math.min(...over)} to ${Math.max(...over)} ms to each RPC call at the median.` : '',
    `${flows.length} real calls, N=${L.n} per side after ${L.warmup} warmups, run interleaved.`,
    setup.length ? `Building the tunnel happens once per run and is not included: ${Math.min(...setup)} to ${Math.max(...setup)} ms over ${setup.length} runs.` : '',
  ].filter(Boolean).join(' ');
}

function renderPayouts(r) {
  const p = r.payouts;
  if (!p) {
    $('pay-list').replaceChildren(h('div', { class: 'card empty' }, 'No payouts yet: npm run agent.'));
    return;
  }
  const items = [...p.payouts.map((x) => ({ ...x, kind: 'payout' })), ...p.wraps.map((w) => ({ ...w, kind: 'wrap' }))]
    .sort((a, b) => (a.blockNumber ?? 0) - (b.blockNumber ?? 0));
  $('pay-list').replaceChildren(...items.map((x) => {
    const wrap = x.kind === 'wrap';
    const st = x.status === 'confirmed' ? 'st-confirmed' : x.status === 'failed' ? 'st-failed' : 'st-pending';
    return h('div', { class: 'pay' },
      h('div', { class: `tok ${wrap ? 'wrap' : x.token === 'WBNB' ? 'w' : ''}`, 'aria-hidden': 'true' }, wrap ? 'WRAP' : x.token),
      h('div', {}, h('div', { class: 'amt' }, wrap ? 'Wrap BNB → WBNB' : `${usd(x.usd)} in ${x.token}`),
        h('div', { class: 'sub mono' }, `${formatWei(x.amountWei)} ${wrap ? 'BNB' : x.token}`)),
      h('div', { class: 'addr-c' }, h('div', { class: 'sub' }, wrap ? 'to the WBNB contract' : 'to payee'),
        h('div', { class: 'addr', title: x.payee ?? '' }, wrap ? '–' : shortAddr(x.payee))),
      h('div', {}, tag(st, x.status), h('div', { class: 'sub' }, x.blockNumber ? `block ${x.blockNumber}` : '–')),
      h('div', { class: 'txl' }, txLink(x.explorerUrl, x.txHash)));
  }));
  $('payouts-meta').textContent = `${p.confirmed} confirmed payouts from agent ${shortAddr(p.agent)}, each priced from the BNB / USD feed and sent through the mixnet. Journal ${p.journal.file}: ${p.journal.entries} entries, hash chain ${p.journal.verified ? 'verified' : 'BROKEN'}.`;
}

function renderIdentity(r) {
  const i = r.identity;
  const box = $('identity');
  if (!i) { box.hidden = true; return; }
  box.hidden = false;
  $('id-agent').textContent = `${i.name ?? 'agent'} #${i.agentId}`;
  $('id-state').replaceChildren(i.onChain?.tokenURIMatches ? tag('ok-t', 'on-chain file verified') : tag('st-pending', 'not verified yet'));
  const tx = (kind) => i.history.filter((t) => t.kind === kind && t.status === 'confirmed').at(-1);
  const row = (k, ...v) => [h('dt', {}, k), h('dd', {}, ...v)];
  const reg = tx('identity-register');
  const uri = tx('identity-uri');
  $('id-grid').replaceChildren(
    ...row('Registry', h('span', { class: 'mono', title: i.agentRegistry }, i.agentRegistry)),
    ...row('Owner', h('span', { class: 'mono', title: i.owner }, shortAddr(i.owner))),
    ...row('Registration file', i.agentURIBytes ? `${i.agentURIBytes} bytes, stored on-chain as a data: URI` : '–'),
    ...row('register()', reg ? txLink(reg.explorerUrl, reg.txHash) : '–'),
    ...row('setAgentURI()', uri ? txLink(uri.explorerUrl, uri.txHash) : '–'));
}

function renderVersions(r) {
  const v = r.versions;
  if (!v) return;
  $('versions').textContent = `@nymproject/mix-fetch ${v['@nymproject/mix-fetch']} · mix-tunnel ${v['@nymproject/mix-tunnel']} · viem ${v.viem} · measured on Node ${v.node}`;
}

async function loadReport() {
  const r = await getJson('/api/report');
  if (!r) {
    $('checks').replaceChildren(h('div', { class: 'card empty' }, 'No report yet: run npm run report.'));
    return;
  }
  renderHero(r);
  renderChecks(r);
  renderPrivacy(r);
  renderBypass(r);
  renderLatency(r);
  renderPayouts(r);
  renderIdentity(r);
  renderVersions(r);
}

renderExternal();
loadState();
loadFlows();
loadReport();
connect();
