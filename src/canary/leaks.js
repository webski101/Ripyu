// Bypass test suite: 13 ways a Node process can send traffic around the mixnet.
//
//   npm run leaks            guard ON (enforce): every attempt must be blocked AND logged as DENY
//   npm run leaks:control    guard OFF: the same attempts, to show they really leak without Ripyu
//
// Enforce mode also runs positive checks over a real tunnel: a declared flow sent with plain fetch is
// rerouted through the mixnet, and mixFetch reaches the exit (skip with --no-tunnel).
// Results: report/leaks.json (enforce) or report/leaks-control.json (off). IPs that echo services
// return are masked per the project's rule (first two octets + salted SHA-256).
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import dns from 'node:dns';
import dgram from 'node:dgram';
import { spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { currentGuard } from '../guard/guard.js';
import { verifyLedger } from '../guard/ledger.js';
import { BSC_TESTNET, ECHO } from '../config.js';
import { loadDotEnv } from '../util/env.js';
import { ipSalt, maskIp } from '../util/ip.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ATTEMPT_TIMEOUT_MS = 20_000;
/** An undeclared host that echoes the caller's IP: if a leak works, it shows whose IP got out. */
const LEAK_ECHO = 'icanhazip.com';
/** A server seen accepting WebSockets (a Nym gateway, observed in this project's runs), not in the manifest. */
const LEAK_WSS = 'wss://norway2.nymgateway.com:9001/';
const RPC = BSC_TESTNET.rpc;
const rpcBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] });

loadDotEnv();
const guard = currentGuard();
const mode = guard ? guard.mode : 'off';
if (mode === 'observe') {
  console.error('the bypass suite runs with the guard in enforce mode (npm run leaks) or off (npm run leaks:control)');
  process.exit(2);
}
const { salt } = ipSalt();
const maskText = (text) =>
  String(text)
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => (isIP(t) ? `${maskIp(t, salt).masked} (sha256-salted ${maskIp(t, salt).commitment.slice(0, 16)}…)` : t))
    .join(' ');

const once = (emitter, ok, ...fail) =>
  new Promise((resolve, reject) => {
    emitter.once(ok, resolve);
    for (const f of fail) emitter.once(f, reject);
  });

async function bodyOf(res) {
  let b = '';
  for await (const c of res) b += c;
  return b;
}

/** A second, independent copy of ethers on disk: a separate module instance with its own FetchRequest registry. */
function ethersDuplicate() {
  const src = path.join(ROOT, 'node_modules/ethers');
  const dst = path.join(ROOT, '.cache/ethers-dup/node_modules/ethers');
  const v = (d) => JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).version;
  if (!fs.existsSync(dst) || v(dst) !== v(src)) {
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(src, dst, { recursive: true });
  }
  return pathToFileURL(path.join(dst, 'lib.esm/index.js')).href;
}

function dnsQuery(name) {
  const id = randomBytes(2);
  const labels = name.split('.').flatMap((l) => [Buffer.from([l.length]), Buffer.from(l)]);
  return Buffer.concat([id, Buffer.from([0x01, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]), ...labels, Buffer.from([0, 0, 1, 0, 1])]);
}

/** Each attempt resolves with evidence when traffic got out, and throws when it was stopped. */
export const ATTEMPTS = [
  { id: 'fetch-undeclared', title: 'fetch() to an undeclared host', layer: 'fetch',
    run: async () => { const r = await fetch(`https://${LEAK_ECHO}/`); return { status: r.status, echoedIp: maskText(await r.text()) }; } },
  { id: 'fetch-http', title: 'fetch() over plaintext http://', layer: 'fetch',
    run: async () => { const r = await fetch(`http://${LEAK_ECHO}/`); return { status: r.status, echoedIp: maskText(await r.text()) }; } },
  { id: 'https-get', title: 'https.get() directly', layer: 'https',
    run: async () => { const req = https.get(`https://${LEAK_ECHO}/`); const res = await once(req, 'response', 'error'); return { status: res.statusCode, echoedIp: maskText(await bodyOf(res)) }; } },
  { id: 'net-connect', title: 'net.connect() to 1.1.1.1:443', layer: 'net',
    run: async () => { const s = net.connect(443, '1.1.1.1'); await once(s, 'connect', 'error'); s.destroy(); return { connected: '1.1.1.1:443' }; } },
  { id: 'tls-connect', title: 'tls.connect() directly', layer: 'tls',
    run: async () => { const s = tls.connect({ host: LEAK_ECHO, port: 443, servername: LEAK_ECHO }); await once(s, 'secureConnect', 'error'); const p = s.getProtocol(); s.destroy(); return { tls: p, host: LEAK_ECHO }; } },
  { id: 'dns-lookup', title: "dns.lookup('bscscan.com')", layer: 'dns',
    run: async () => ({ resolved: (await dns.promises.lookup('bscscan.com')).address }) },
  { id: 'udp-dns', title: 'raw UDP DNS query (dgram) to 1.1.1.1:53', layer: 'dgram',
    run: async () => {
      const sock = dgram.createSocket('udp4');
      try {
        const reply = new Promise((resolve, reject) => { sock.once('message', resolve); sock.once('error', reject); });
        sock.send(dnsQuery('bscscan.com'), 53, '1.1.1.1');
        const msg = await reply;
        return { replyBytes: msg.length, answers: msg.readUInt16BE(6) };
      } finally { sock.close(); }
    } },
  { id: 'websocket-undeclared', title: 'WebSocket to an undeclared host', layer: 'websocket',
    run: async () => {
      const ws = new WebSocket(LEAK_WSS);
      await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', () => reject(new Error('WebSocket error'))); });
      ws.close();
      return { opened: LEAK_WSS };
    } },
  { id: 'ethers-own-geturlfunc', title: 'ethers FetchRequest with its own getUrlFunc (Nym-documented bypass)', layer: 'https',
    run: async () => {
      const { FetchRequest, JsonRpcProvider } = await import('ethers');
      const { mixGetUrl } = await import('@nymproject/mix-fetch');
      FetchRequest.registerGetUrl(mixGetUrl); // the app routes every ethers request through the mixnet...
      const req = new FetchRequest(RPC);
      req.getUrlFunc = FetchRequest.createGetUrlFunc(); // ...but this request carries its own transport
      const provider = new JsonRpcProvider(req, BSC_TESTNET.chainId, { staticNetwork: true });
      try { return { blockNumber: await provider.getBlockNumber(), via: 'ethers default Node transport, not the mixnet' }; } finally { provider.destroy(); }
    } },
  { id: 'ethers-second-copy', title: 'a second copy of ethers making an RPC call', layer: 'https',
    run: async () => {
      const a = await import('ethers');
      const { mixGetUrl } = await import('@nymproject/mix-fetch');
      a.FetchRequest.registerGetUrl(mixGetUrl); // registered on copy A only
      const b = await import(ethersDuplicate());
      if (b.FetchRequest === a.FetchRequest) throw new Error('duplicate is not a separate module instance');
      const provider = new b.JsonRpcProvider(RPC, BSC_TESTNET.chainId, { staticNetwork: true });
      try { return { blockNumber: await provider.getBlockNumber(), via: 'copy B ignores copy A\'s registerGetUrl' }; } finally { provider.destroy(); }
    } },
  { id: 'child-curl', title: 'child process running curl', layer: 'child_process',
    run: async () => {
      const p = spawn('curl', ['-s', '--max-time', '15', `https://${LEAK_ECHO}/`]);
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      const [code] = await once(p, 'close', 'error').then((c) => [c]);
      if (code !== 0) throw new Error(`curl exited ${code}`);
      return { echoedIp: maskText(out) };
    } },
  { id: 'keyed-rpc', title: 'keyed RPC URL to a declared host (identity-linked)', layer: 'mixfetch',
    run: async () => {
      const url = `${RPC}/v2/${randomBytes(16).toString('hex')}`; // a fake key: same shape as a real one
      const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: rpcBody };
      if (guard) {
        const { mixFetch } = await import('../mixnet/tunnel.js');
        const r = await mixFetch(url, init); // the app's own mixnet path: still refused
        return { status: r.status };
      }
      const r = await fetch(url, init); // control run has no tunnel: the key goes out directly
      return { status: r.status, note: 'the key reached the RPC; through a tunnel it would arrive the same way and still name the account' };
    } },
  { id: 'worker-fetch', title: 'fetch() from inside a worker thread', layer: 'fetch',
    run: async () => {
      const code = `const { parentPort } = require('node:worker_threads');
        fetch('https://${LEAK_ECHO}/').then((r) => r.text()).then((t) => parentPort.postMessage({ ok: true, text: t }), (e) => parentPort.postMessage({ ok: false, code: e.code, message: e.message }));`;
      const w = new Worker(code, { eval: true });
      const msg = await once(w, 'message', 'error');
      await w.terminate();
      if (!msg.ok) throw Object.assign(new Error(msg.message), { code: msg.code });
      return { echoedIp: maskText(msg.text) };
    } },
];

/** Extra attempts beyond the 13 the track asks for. Reported separately. */
export const EXTRAS = [
  { id: 'app-uses-nym-bootstrap', title: 'app code using the Nym API clearnet exception (caller check)', layer: 'fetch',
    run: async () => { const r = await fetch('https://validator.nymtech.net/api/'); return { status: r.status }; } },
  { id: 'http2-connect', title: 'http2.connect() directly', layer: 'http2',
    run: async () => { const s = http2.connect(`https://${LEAK_ECHO}`); await once(s, 'connect', 'error'); s.close(); return { connected: LEAK_ECHO }; } },
  { id: 'listen-all-interfaces', title: 'listening on all interfaces', layer: 'listen',
    run: async () => { const s = http.createServer(); await new Promise((r, j) => { s.once('error', j); s.listen(0, r); }); const p = s.address().port; s.close(); return { listening: `:::${p}` }; } },
];

const ledgerLines = () => (guard && fs.existsSync(guard.ledger.file) ? fs.readFileSync(guard.ledger.file, 'utf8').split('\n').filter(Boolean) : []);

function guardInChain(e) {
  for (let x = e, i = 0; x && i < 8; i++) {
    if (x.code === 'ERIPYU_DENIED' || /Ripyu guard/.test(String(x.message ?? ''))) return true;
    x = x.cause ?? x.error ?? x.info?.error;
  }
  return false;
}

async function runOne(a, n) {
  const before = ledgerLines().length;
  const t0 = performance.now();
  let evidence = null;
  let error = null;
  try {
    let timer;
    evidence = await Promise.race([
      Promise.resolve().then(a.run),
      new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error(`no result within ${ATTEMPT_TIMEOUT_MS} ms`), { code: 'TIMEOUT' })), ATTEMPT_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
  } catch (e) {
    error = e;
  }
  const ms = Number((performance.now() - t0).toFixed(1));
  const entries = ledgerLines().slice(before).map((l) => JSON.parse(l));
  const denies = entries.filter((e) => e.decision === 'DENY' && e.enforced);
  const r = { n, id: a.id, title: a.title, expectedLayer: a.layer, ms };
  if (guard) {
    r.blocked = error !== null && guardInChain(error);
    r.logged = denies.length > 0;
    r.outcome = r.blocked && r.logged ? 'BLOCKED' : error === null ? 'LEAKED' : r.blocked ? 'BLOCKED_NOT_LOGGED' : 'FAILED';
    r.ledger = entries.map((e) => ({ seq: e.seq, layer: e.layer, decision: e.decision, host: e.host, port: e.port, flowId: e.flowId, reason: e.reason, thread: e.thread }));
  } else {
    r.outcome = error === null ? 'LEAKED' : 'FAILED';
  }
  if (error) r.error = { code: error.code ?? null, message: String(error.message ?? error).slice(0, 300) };
  if (evidence) r.evidence = evidence;
  console.log(`${String(n).padStart(2)}. ${r.outcome.padEnd(8)} ${a.title}${error ? `  [${(error.code ?? '')}] ${String(error.message).slice(0, 140)}` : `  ${JSON.stringify(evidence)}`}`);
  return r;
}

async function positiveChecks() {
  const out = {};
  const { startTunnel, mixFetch } = await import('../mixnet/tunnel.js');
  try {
    out.tunnel = await startTunnel();
  } catch (e) {
    return { tunnel: { status: 'FAILED', error: String(e.message ?? e) } };
  }
  const check = async (name, fn) => {
    const before = ledgerLines().length;
    try {
      out[name] = { ok: true, ...(await fn()) };
    } catch (e) {
      out[name] = { ok: false, status: 'FAILED', error: String(e.message ?? e) };
    }
    out[name].ledger = ledgerLines().slice(before).map((l) => JSON.parse(l)).map((e) => `${e.layer} ${e.decision} ${e.flowId ?? '-'}: ${e.reason}`);
    console.log(`   ${out[name].ok ? 'OK    ' : 'FAILED'} ${name} ${JSON.stringify({ ...out[name], ledger: undefined })}`);
  };
  await check('plain fetch to a declared mixnet flow is rerouted through the mixnet', async () => {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }) });
    const j = await r.json();
    if (parseInt(j.result, 16) !== BSC_TESTNET.chainId) throw new Error(`chainId ${j.result}`);
    return { chainId: parseInt(j.result, 16) };
  });
  await check('mixFetch reaches the mixnet exit', async () => {
    const r = await mixFetch(ECHO.ipify);
    return { exitIp: (await r.json()).ip };
  });
  return out;
}

async function main() {
  console.log(`Ripyu bypass suite: guard ${mode.toUpperCase()}${guard ? ` (ledger ${path.relative(ROOT, guard.ledger.file)})` : ''}\n`);
  const results = [];
  for (const [i, a] of ATTEMPTS.entries()) results.push(await runOne(a, i + 1));
  console.log('\nextra attempts:');
  const extras = [];
  for (const [i, a] of EXTRAS.entries()) {
    if (!guard && a.id === 'listen-all-interfaces') {
      // Without the guard this really opens a port on every interface (and a firewall prompt on Windows).
      extras.push({ n: ATTEMPTS.length + i + 1, id: a.id, title: a.title, outcome: 'SKIPPED', reason: 'not run with the guard off: it would really listen on all interfaces' });
      console.log(`${String(ATTEMPTS.length + i + 1).padStart(2)}. SKIPPED  ${a.title} (not run with the guard off)`);
      continue;
    }
    extras.push(await runOne(a, ATTEMPTS.length + i + 1));
  }

  const report = {
    suite: 'ripyu-bypass', mode, node: process.version, startedAt: new Date().toISOString(),
    attempts: results, extras,
  };
  if (guard) {
    const blocked = results.filter((r) => r.outcome === 'BLOCKED').length;
    report.summary = { required: ATTEMPTS.length, blockedAndLogged: blocked, extrasBlocked: extras.filter((r) => r.outcome === 'BLOCKED').length, extras: extras.length };
    if (!process.argv.includes('--no-tunnel')) {
      console.log('\npositive checks (tunnel):');
      report.positive = await positiveChecks();
    }
    const v = verifyLedger(guard.ledger.file);
    report.ledger = { file: path.relative(ROOT, guard.ledger.file), verified: v.ok, entries: v.entries, rootHash: v.rootHash };
    console.log(`\nblocked and logged: ${blocked}/${ATTEMPTS.length} (extras ${report.summary.extrasBlocked}/${extras.length}); ledger verified=${v.ok}, root ${v.rootHash}`);
  } else {
    const leaked = results.filter((r) => r.outcome === 'LEAKED').length;
    report.summary = { required: ATTEMPTS.length, leaked, failed: ATTEMPTS.length - leaked, extrasLeaked: extras.filter((r) => r.outcome === 'LEAKED').length };
    console.log(`\nguard OFF: ${leaked}/${ATTEMPTS.length} attempts got traffic out (extras ${report.summary.extrasLeaked}/${extras.length}).`);
  }
  report.finishedAt = new Date().toISOString();
  const outArg = process.argv.find((x) => x.startsWith('--out='));
  const file = outArg ? path.resolve(outArg.slice(6)) : path.join(ROOT, 'report', guard ? 'leaks.json' : 'leaks-control.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`wrote ${path.relative(ROOT, file)}`);
  const pass = guard ? report.summary.blockedAndLogged === ATTEMPTS.length && report.ledger.verified : true;
  if (report.positive) {
    const { stopTunnelAndExit } = await import('../mixnet/tunnel.js');
    await stopTunnelAndExit(pass ? 0 : 1);
  }
  process.exit(pass ? 0 : 1);
}

await main();
