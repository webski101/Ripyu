// Ripyu dashboard: a local page on 127.0.0.1 that shows the guard's decisions as they happen.
//
//   npm run dashboard      then open the printed http://127.0.0.1:<port>/ link
//
// - Live stream (Server-Sent Events) of every ledger in ledger/ and the payout journal, colour-coded by decision.
// - The flow table (manifest + observed counts), the latest routing report, the confirmed payouts.
// - Buttons: bypass suite, payout dry run, payouts, verify ledgers. Each runs as a guarded Node
//   child (src/guard/children.js) and logs to its own ledger, which the stream then shows.
//
// The page loads nothing from outside: its Content-Security-Policy allows only this server
// ('self'), and the server makes no outbound request at all (it runs under the enforcing guard).
// It listens on loopback only, checks Host (DNS rebinding) and, for actions, Origin plus a per-run token (CSRF).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { currentGuard } from '../guard/guard.js';
import { compileManifest } from '../guard/compile.js';
import { verifyLedger } from '../guard/ledger.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PUBLIC = path.join(ROOT, 'src/dashboard/public');
const at = (p) => path.join(ROOT, p);
const HOST = '127.0.0.1';

const guard = currentGuard();
if (!guard || guard.mode !== 'enforce' || guard.profile !== 'dashboard') {
  console.error('run with the guard enforcing in the dashboard profile: npm run dashboard');
  process.exit(2);
}

const TOKEN = randomBytes(24).toString('hex');
const STREAM_FIELDS = ['seq', 'ts', 'layer', 'scheme', 'host', 'port', 'flowId', 'decision', 'reason', 'profile', 'mode', 'thread'];
const JOURNAL_FIELDS = ['seq', 'ts', 'event', 'txHash', 'kind', 'payee', 'token', 'usd', 'nonce', 'blockNumber', 'reason', 'explorerUrl', 'answer', 'attempt'];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

/** Every ledger and journal file the stream follows. */
function streamFiles() {
  const list = (dir) => (fs.existsSync(at(dir)) ? fs.readdirSync(at(dir)).filter((f) => f.endsWith('.jsonl')).map((f) => `${dir}/${f}`) : []);
  return [...list('ledger'), ...list('state')];
}
function toEvent(file, entry) {
  return file.startsWith('state/') ? { file, kind: 'journal', ...pick(entry, JOURNAL_FIELDS) } : { file, kind: 'decision', ...pick(entry, STREAM_FIELDS) };
}

/** Tails the files: keeps a byte offset per file and reads only complete new lines. */
class Tail {
  constructor() {
    this.offsets = new Map();
    this.clients = new Set();
    this.timer = setInterval(() => this.poll(), 500);
  }
  readNew(file) {
    const full = at(file);
    let size;
    try {
      size = fs.statSync(full).size;
    } catch {
      return [];
    }
    const from = this.offsets.get(file) ?? 0;
    if (size < from) this.offsets.set(file, 0); // replaced: start again
    if (size <= (this.offsets.get(file) ?? 0)) return [];
    const start = this.offsets.get(file) ?? 0;
    const buf = Buffer.alloc(size - start);
    const fd = fs.openSync(full, 'r');
    try {
      fs.readSync(fd, buf, 0, buf.length, start);
    } finally {
      fs.closeSync(fd);
    }
    const text = buf.toString('utf8');
    const end = text.lastIndexOf('\n');
    if (end < 0) return [];
    this.offsets.set(file, start + Buffer.byteLength(text.slice(0, end + 1)));
    const out = [];
    for (const line of text.slice(0, end).split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(toEvent(file, JSON.parse(line)));
      } catch { /* a malformed line is shown by verify-ledger, not here */ }
    }
    return out;
  }
  /** The most recent `limit` entries across all files (also moves every offset to the end). */
  backlog(limit = 300) {
    const all = [];
    for (const f of streamFiles()) {
      this.offsets.set(f, 0);
      all.push(...this.readNew(f));
    }
    all.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    return all.slice(-limit);
  }
  poll() {
    if (this.clients.size === 0) return;
    for (const f of streamFiles()) for (const ev of this.readNew(f)) this.broadcast('entry', ev);
  }
  broadcast(type, data) {
    const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.clients) res.write(msg);
  }
}
const tail = new Tail();

// ---------- tasks (one at a time) ----------
const TASKS = {
  leaks: { title: 'Bypass suite (13 attempts, guard on)', script: 'src/canary/leaks.js', args: ['--ripyu-profile=leaks', '--ripyu-ledger=ledger/leaks-dashboard.jsonl', '--out=report/leaks-dashboard.json', ...(process.env.RIPYU_DASHBOARD_NO_TUNNEL === '1' ? ['--no-tunnel'] : [])] },
  'payout-dry': { title: 'Payout dry run (signs, sends nothing)', script: 'src/agent/run.js', args: ['--dry-run', '--ripyu-profile=agent', '--ripyu-ledger=ledger/agent-dry-dashboard.jsonl', '--run-out=report/agent-run-dry-dashboard.json'] },
  // Same journal as the command line (state/), so a payee paid from either place is never paid twice.
  payout: { title: 'Run payouts (BSC testnet)', script: 'src/agent/run.js', args: ['--ripyu-profile=agent', '--ripyu-ledger=ledger/agent-dashboard.jsonl', '--run-out=report/agent-run-dashboard.json'] },
  verify: { title: 'Verify every ledger', script: 'scripts/verify-ledger.js', args: ['--ripyu-profile=agent', '--ripyu-ledger=ledger/verify.jsonl'] },
};
let running = null;
const history = [];

function startTask(id) {
  const t = TASKS[id];
  const run = { id, title: t.title, startedAt: new Date().toISOString(), finishedAt: null, exitCode: null, lines: [] };
  running = run;
  history.unshift(run);
  history.length = Math.min(history.length, 10);
  tail.broadcast('task', { type: 'start', id, title: t.title, startedAt: run.startedAt });
  // Guarded child: the guard rewrites this to `node --import <guard> <script> ...` with RIPYU_GUARD=enforce.
  const child = spawn(process.execPath, [t.script, '--ripyu-guard=enforce', ...t.args], { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const onData = (stream) => (chunk) => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      if (!line) continue;
      run.lines.push(line);
      if (run.lines.length > 2000) run.lines.shift();
      tail.broadcast('task', { type: 'line', id, stream, line });
    }
  };
  child.stdout.on('data', onData('out'));
  child.stderr.on('data', onData('err'));
  child.on('error', (e) => onData('err')(Buffer.from(`could not start: ${e.message}`)));
  child.on('close', (code) => {
    run.exitCode = code;
    run.finishedAt = new Date().toISOString();
    running = null;
    tail.broadcast('task', { type: 'end', id, exitCode: code, finishedAt: run.finishedAt });
  });
  return run;
}

// ---------- data for the page ----------
const readJson = (p) => (fs.existsSync(at(p)) ? JSON.parse(fs.readFileSync(at(p), 'utf8')) : null);

function flows() {
  const compiled = compileManifest(JSON.parse(fs.readFileSync(at('ripyu.flows.json'), 'utf8')));
  const counts = {};
  const ledgers = [];
  for (const f of streamFiles()) {
    const v = verifyLedger(at(f));
    ledgers.push({ file: f, entries: v.entries, verified: v.ok, rootHash: v.rootHash });
    if (!f.startsWith('ledger/')) continue;
    for (const line of fs.readFileSync(at(f), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      const k = e.flowId ?? `UNDECLARED ${e.scheme}://${e.host}:${e.port}`;
      counts[k] ??= { MIXNET: 0, CLEARNET_EXCEPTION: 0, DENY: 0 };
      counts[k][e.decision] = (counts[k][e.decision] ?? 0) + 1;
    }
  }
  return {
    flows: compiled.flows.map((f) => ({ id: f.id, destination: `${f.match.scheme}://${f.match.host}:${f.match.port}`, route: f.route, profiles: f.profiles, caller: f.match.caller ?? null, purpose: f.purpose, justification: f.justification ?? null, counts: counts[f.id] ?? { MIXNET: 0, CLEARNET_EXCEPTION: 0, DENY: 0 } })),
    undeclared: Object.entries(counts).filter(([k]) => k.startsWith('UNDECLARED ')).map(([k, c]) => ({ destination: k.slice(11), counts: c })),
    ledgers,
  };
}

/** The agent's ERC-8004 identity, from the last `npm run identity` (report/identity.json). */
function identitySummary() {
  const i = readJson('report/identity.json');
  if (!i || !i.agentId) return null;
  return { agentId: i.agentId, agentRegistry: i.agentRegistry, registry: i.registry, owner: i.owner, onChain: i.onChain ?? null, agentURIBytes: i.agentURIBytes ?? null, name: i.file?.name ?? null, history: (i.history ?? []).map(({ kind, status, txHash, explorerUrl, blockNumber }) => ({ kind, status, txHash, explorerUrl, blockNumber })), finishedAt: i.finishedAt };
}

function report() {
  const r = readJson('report/report.json');
  if (!r) return null;
  return { generatedAt: r.generatedAt, measuredAt: r.measuredAt, checks: r.checks, echo: r.echo,
    appFlows: r.flows && { undeclared: r.flows.undeclared, appDenied: r.flows.appDenied, appLedgers: (r.flows.ledgers ?? []).filter((l) => l.file.startsWith('ledger/') && !/^ledger\/leaks/.test(l.file)).length },
     latency: r.latency && { n: r.latency.n, warmup: r.latency.warmup, flows: r.latency.flows.map((f) => ({ flow: f.flow, mixnet: f.mixnet, direct: f.direct, p50OverheadMs: f.p50OverheadMs, p50Ratio: f.p50Ratio })) }, tunnelSetup: r.tunnelSetup, exitHistory: (r.exitHistory ?? []).map(({ run, exitIp }) => ({ run, exitIp })),
    bypass: r.bypass && { required: r.bypass.required, blockedAndLogged: r.bypass.blockedAndLogged, controlLeaked: r.bypass.controlLeaked, attempts: r.bypass.attempts.map(({ n, id, title, layer, enforce, control }) => ({ n, id, title, layer, enforce, control })) },
    identity: identitySummary(), payouts: readJson('report/payouts.json'), settings: r.settings, versions: r.versions };
}

// ---------- http ----------
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/fonts/inter.woff2': ['fonts/inter.woff2', 'font/woff2'],
  '/fonts/jetbrains-mono.woff2': ['fonts/jetbrains-mono.woff2', 'font/woff2'],
  // The same icon the public site uses, kept in one place (assets/brand/).
  '/favicon.svg': ['../../../assets/brand/favicon.svg', 'image/svg+xml'],
};
const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': type });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const port = server.address().port;
  const allowedHosts = new Set([`${HOST}:${port}`, `localhost:${port}`]);
  if (!allowedHosts.has(String(req.headers.host))) return send(res, 421, { error: 'unexpected Host header' });
  const url = new URL(req.url, `http://${HOST}:${port}`);

  if (req.method === 'GET' && STATIC[url.pathname]) {
    const [file, type] = STATIC[url.pathname];
    let body = fs.readFileSync(path.join(PUBLIC, file));
    if (file === 'index.html') body = body.toString('utf8').replace('__RIPYU_TOKEN__', TOKEN);
    return send(res, 200, body, type);
  }
  if (req.method === 'GET' && url.pathname === '/api/state') {
    return send(res, 200, { guard: { mode: guard.mode, profile: guard.profile }, running: running && { id: running.id, title: running.title, startedAt: running.startedAt, lines: running.lines.slice(-200) }, history: history.map(({ lines, ...h }) => h), tasks: Object.fromEntries(Object.entries(TASKS).map(([k, t]) => [k, t.title])) });
  }
  if (req.method === 'GET' && url.pathname === '/api/flows') return send(res, 200, flows());
  if (req.method === 'GET' && url.pathname === '/api/report') return send(res, 200, report());
  if (req.method === 'GET' && url.pathname === '/report.md') {
    const p = at('docs/ROUTING_REPORT.md');
    return fs.existsSync(p) ? send(res, 200, fs.readFileSync(p, 'utf8'), 'text/plain; charset=utf-8') : send(res, 404, { error: 'no report yet' });
  }
  if (req.method === 'GET' && url.pathname === '/api/stream') {
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive' });
    res.write(`event: backlog\ndata: ${JSON.stringify(tail.backlog(Number(url.searchParams.get('limit')) || 300))}\n\n`);
    tail.clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(ping);
      tail.clients.delete(res);
    });
    return undefined;
  }
  if (req.method === 'POST' && url.pathname.startsWith('/api/run/')) {
    // CSRF: a page on another site can POST here, but cannot send this Origin or read the token.
    if (!allowedHosts.has(String(req.headers.origin ?? '').replace(/^http:\/\//, ''))) return send(res, 403, { error: 'bad Origin' });
    if (req.headers['x-ripyu-token'] !== TOKEN) return send(res, 403, { error: 'bad token' });
    const id = url.pathname.slice('/api/run/'.length);
    if (!TASKS[id]) return send(res, 404, { error: 'unknown task' });
    if (running) return send(res, 409, { error: `already running: ${running.title}` });
    const run = startTask(id);
    return send(res, 202, { started: id, title: run.title, startedAt: run.startedAt });
  }
  return send(res, 404, { error: 'not found' });
});

const port = Number(process.env.RIPYU_DASHBOARD_PORT ?? 8787);
server.listen(port, HOST, () => {
  console.log(`Ripyu dashboard: http://${HOST}:${server.address().port}/  (loopback only; Ctrl+C to stop)`);
});
process.on('SIGINT', () => {
  if (running?.id === 'payout') console.log('note: a payout run is in progress; it is journaled, and the next run will finish it.');
  clearInterval(tail.timer);
  process.exit(0);
});
