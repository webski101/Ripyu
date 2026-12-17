// Phase 4, step 1: live measurements for the routing report. Runs under the enforcing guard in
// the "report" profile, which alone may make the declared direct (clearnet) baseline requests.
//
//   npm run report            (measure, then build)
//   npm run report:measure    (this step only)
//
// 1. IP echo: api.ipify.org and checkip.amazonaws.com, each directly and through the mixnet.
//    The direct IP is never written anywhere: only its masked form and a salted SHA-256 commitment.
//    The mixnet exit IP is shown in full, unless it equals the direct IP (then it is masked too and
//    the check FAILS: that would mean the "mixnet" request did not use the mixnet).
// 2. Latency: eth_blockNumber, Chainlink price eth_call, eth_getBalance, eth_getTransactionCount,
//    each N=20 times after 2 warmups, mixnet and direct interleaved (alternating which goes first).
//    Mixnet reads use the agent's address; direct reads use PRIVATE_KEY_BASELINE's address, so the
//    agent's address is never sent from this machine's own IP.
// Failed samples are kept, as FAILED with their error. Nothing is rounded beyond 0.1 ms.
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { privateKeyToAccount } from 'viem/accounts';
import { BSC_TESTNET, ECHO } from '../src/config.js';
import { currentGuard } from '../src/guard/guard.js';
import { startTunnel, mixFetch, stopTunnelAndExit, tunnelInfo } from '../src/mixnet/tunnel.js';
import { createRpc } from '../src/chain/rpc.js';
import { ipSalt, maskIp } from '../src/util/ip.js';
import { loadDotEnv } from '../src/util/env.js';
import { isIP } from 'node:net';

const N = Number(process.env.RIPYU_LATENCY_N || 20);
const WARMUP = 2;
const OUT = 'report/measurements.json';
const ECHO_CHECKIP = 'https://checkip.amazonaws.com/';

const guard = currentGuard();
if (!guard || guard.mode !== 'enforce' || guard.profile !== 'report') {
  console.error('run with the guard enforcing in the report profile: npm run report');
  process.exit(2);
}
loadDotEnv();
const keyOk = (k) => /^0x[0-9a-fA-F]{64}$/.test(process.env[k] ?? '');
if (!keyOk('PRIVATE_KEY_TESTNET') || !keyOk('PRIVATE_KEY_BASELINE')) {
  console.error('PRIVATE_KEY_TESTNET and PRIVATE_KEY_BASELINE must be set in .env (npm run init-env)');
  process.exit(2);
}
const agent = privateKeyToAccount(process.env.PRIVATE_KEY_TESTNET).address;
const baseline = privateKeyToAccount(process.env.PRIVATE_KEY_BASELINE).address;
const { salt, ephemeral } = ipSalt();
const ms = (t0) => Number((performance.now() - t0).toFixed(1));
const err = (e) => `${e?.name ?? 'Error'}: ${String(e?.message ?? e).slice(0, 300)}`;

const out = {
  kind: 'ripyu-report-measurements',
  startedAt: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  guard: { mode: guard.mode, profile: guard.profile, ledger: 'ledger/report.jsonl' },
  addresses: { mixnetReads: agent, directReads: baseline },
  ipCommitment: { scheme: 'sha256(RIPYU_IP_SALT + "|" + ip)', saltFromEnv: !ephemeral },
  tunnel: null,
  echo: null,
  latency: null,
};
/** Raw direct IPs seen this run: used only for the leak self-check at the end, never written. */
const directIps = new Set();

const rawIp = (text) => {
  const t = String(text).trim();
  if (!isIP(t)) throw new Error(`echo answered something that is not an IP (${t.length} chars)`);
  return t;
};
async function echo(name, url, fetchFn, parse) {
  const t0 = performance.now();
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(90_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { ok: true, ms: ms(t0), ip: rawIp(await parse(res)) };
  } catch (e) {
    return { ok: false, status: 'FAILED', ms: ms(t0), error: err(e) };
  }
}
const viaIpify = async (res) => (await res.json()).ip;
const viaText = async (res) => res.text();

// ---- tunnel ----
try {
  await startTunnel();
  out.tunnel = { ok: true, ...tunnelInfo };
  console.log(`[tunnel] ready in ${tunnelInfo.setupMs} ms (cover traffic and Poisson on: ${!tunnelInfo.opts.disableCoverTraffic && !tunnelInfo.opts.disablePoissonTraffic})`);
} catch (e) {
  out.tunnel = { ok: false, status: 'FAILED', error: err(e) };
  console.error(`[tunnel] FAILED: ${err(e)}`);
}

// ---- IP echo ----
{
  const services = [
    { service: 'api.ipify.org', url: ECHO.ipify, parse: viaIpify },
    { service: 'checkip.amazonaws.com', url: ECHO_CHECKIP, parse: viaText },
  ];
  const rows = [];
  for (const s of services) {
    const direct = await echo(s.service, s.url, globalThis.fetch, s.parse);
    if (direct.ok) directIps.add(direct.ip);
    const mixnet = out.tunnel.ok ? await echo(s.service, s.url, mixFetch, s.parse) : { ok: false, status: 'FAILED', error: 'tunnel did not start' };
    rows.push({ service: s.service, url: s.url, direct, mixnet });
  }
  // Publishable form: direct masked + commitment; mixnet in full unless it equals a direct IP.
  out.echo = rows.map(({ service, url, direct, mixnet }) => {
    const d = direct.ok ? { ok: true, ms: direct.ms, ...maskIp(direct.ip, salt) } : direct;
    let m = mixnet;
    let check;
    if (mixnet.ok && directIps.has(mixnet.ip)) {
      m = { ok: true, ms: mixnet.ms, ...maskIp(mixnet.ip, salt), equalsDirect: true };
      check = { status: 'FAILED', reason: 'the mixnet request echoed this machine\'s own IP' };
    } else if (mixnet.ok && direct.ok) {
      m = { ok: true, ms: mixnet.ms, exitIp: mixnet.ip };
      check = { status: 'PASSED', reason: 'mixnet exit IP differs from the direct IP' };
    } else {
      if (mixnet.ok) m = { ok: true, ms: mixnet.ms, exitIp: mixnet.ip };
      check = { status: 'FAILED', reason: `cannot compare: ${!direct.ok ? `direct ${direct.error}` : ''}${!direct.ok && !mixnet.ok ? '; ' : ''}${!mixnet.ok ? `mixnet ${mixnet.error}` : ''}` };
    }
    return { service, url, direct: d, mixnet: m, check };
  });
  for (const r of out.echo) {
    console.log(`[echo] ${r.service.padEnd(22)} direct ${r.direct.ok ? `${r.direct.masked} (commit ${r.direct.commitment.slice(0, 12)}…)` : `FAILED ${r.direct.error}`}  |  mixnet ${r.mixnet.ok ? (r.mixnet.exitIp ?? r.mixnet.masked) : `FAILED ${r.mixnet.error}`}  ->  ${r.check.status}`);
  }
}

// ---- latency ----
{
  const mixRpc = createRpc({ url: BSC_TESTNET.rpc, fetchFn: mixFetch });
  const directRpc = createRpc({ url: BSC_TESTNET.rpc, fetchFn: globalThis.fetch });
  const feed = BSC_TESTNET.feeds.bnbUsd.address;
  const flows = [
    { id: 'eth_blockNumber', call: (rpc) => rpc.call('eth_blockNumber', []) },
    { id: 'eth_call latestRoundData (Chainlink BNB/USD)', call: (rpc) => rpc.call('eth_call', [{ to: feed, data: '0xfeaf968c' }, 'latest']) },
    { id: 'eth_getBalance', call: (rpc, addr) => rpc.call('eth_getBalance', [addr, 'latest']) },
    { id: 'eth_getTransactionCount', call: (rpc, addr) => rpc.call('eth_getTransactionCount', [addr, 'latest']) },
  ];
  const sides = { mixnet: { rpc: mixRpc, addr: agent }, direct: { rpc: directRpc, addr: baseline } };
  async function sample(flow, side) {
    const t0 = performance.now();
    try {
      await flow.call(sides[side].rpc, sides[side].addr);
      return { ok: true, ms: ms(t0) };
    } catch (e) {
      return { ok: false, status: 'FAILED', ms: ms(t0), error: err(e) };
    }
  }
  out.latency = { n: N, warmup: WARMUP, method: 'sequential; each iteration runs one mixnet and one direct sample, alternating which goes first; warmups are discarded', flows: [] };
  for (const flow of flows) {
    const rec = { flow: flow.id, warmup: { mixnet: [], direct: [] }, samples: { mixnet: [], direct: [] } };
    const sideList = out.tunnel.ok ? ['mixnet', 'direct'] : ['direct'];
    for (let i = 0; i < WARMUP; i++) for (const side of sideList) rec.warmup[side].push(await sample(flow, side));
    for (let i = 0; i < N; i++) {
      const order = i % 2 === 0 ? sideList : [...sideList].reverse();
      for (const side of order) rec.samples[side].push(await sample(flow, side));
    }
    if (!out.tunnel.ok) rec.samples.mixnet = [{ ok: false, status: 'FAILED', error: 'tunnel did not start' }];
    out.latency.flows.push(rec);
    const okMs = (side) => rec.samples[side].filter((s) => s.ok).map((s) => s.ms).sort((a, b) => a - b);
    const med = (a) => (a.length ? a[Math.ceil(a.length / 2) - 1] : 'FAILED');
    console.log(`[latency] ${flow.id.padEnd(44)} mixnet ok ${okMs('mixnet').length}/${rec.samples.mixnet.length} p50 ${med(okMs('mixnet'))} ms | direct ok ${okMs('direct').length}/${rec.samples.direct.length} p50 ${med(okMs('direct'))} ms`);
  }
}

out.decisions = guard.counts;
out.finishedAt = new Date().toISOString();
const text = `${JSON.stringify(out, null, 2)}\n`;
// Rule 6 self-check: the direct IP must not appear anywhere in what gets committed.
for (const ip of directIps) {
  if (text.includes(ip)) {
    console.error('refusing to write measurements: the direct IP would appear unmasked');
    await stopTunnelAndExit(1);
  }
}
fs.mkdirSync('report', { recursive: true });
fs.writeFileSync(OUT, text);
console.log(`\nwrote ${OUT}; decisions this run: ${JSON.stringify(guard.counts)}`);
await stopTunnelAndExit(out.tunnel.ok ? 0 : 1);
