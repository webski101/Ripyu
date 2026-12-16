// Phase 0 spike: does the Nym mixnet work from Node, and does BSC testnet answer through it?
//
//   npm run spike            (or: node scripts/spike.js [--debug])
//
// Prints every measurement or FAILED with the error. Never rounds, never retries silently.
import dc from 'node:diagnostics_channel';
import { performance } from 'node:perf_hooks';
import { setupMixTunnel, mixFetch, disconnectMixTunnel, getTunnelState } from '@nymproject/mix-fetch';
import { ipSalt, maskIp } from '../src/util/ip.js';

const ECHO_URL = 'https://api.ipify.org?format=json';
// BSC testnet (chainId 97). Source: docs.bnbchain.org, BSC JSON-RPC endpoint page, checked 2026-12-16;
// eth_chainId returned 0x61 with HTTP 200 and no redirect.
const RPC = process.env.RIPYU_BSC_TESTNET_RPC ?? 'https://bsc-testnet-dataseed.bnbchain.org';
// setupMixTunnel() can stay pending forever when the gateway WebSocket fails (observed 2026-12-16 with
// mix-fetch 3.1.2), and Node then exits with code 13 once nothing else keeps the loop alive. Bound it.
const SETUP_DEADLINE_MS = Number(process.env.RIPYU_SETUP_DEADLINE_MS ?? 180_000);
const debug = process.argv.includes('--debug');
const results = { startedAt: new Date().toISOString(), node: process.version, steps: {}, sockets: [] };

// Every net socket the main thread opens (fetch, WebSocket, http, https), as in Nym's Node example.
// Phase 1 replaces this with the guard; here it only shows where the spike's traffic went.
dc.subscribe('net.client.socket', ({ socket }) => {
  socket.once('connect', () => results.sockets.push({ at: new Date().toISOString(), remote: `${socket.remoteAddress}:${socket.remotePort}`, host: socket._host ?? null }));
});

const ms = (t0) => Number((performance.now() - t0).toFixed(1));
const errInfo = (e) => ({ name: e?.name, message: String(e?.message ?? e), cause: e?.cause ? String(e.cause?.message ?? e.cause) : undefined });

async function step(name, fn) {
  const t0 = performance.now();
  try {
    const value = await fn();
    results.steps[name] = { ok: true, ms: ms(t0), ...value };
  } catch (e) {
    results.steps[name] = { ok: false, ms: ms(t0), status: 'FAILED', error: errInfo(e) };
  }
  console.log(`[${name}]`, JSON.stringify(results.steps[name]));
  return results.steps[name];
}

async function rpc(fetchFn, method) {
  const res = await fetchFn(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }),
    redirect: 'manual',
    signal: AbortSignal.timeout(90_000), // read-only call: safe to abort
  });
  if (res.status >= 300 && res.status < 400) throw new Error(`redirect ${res.status} to ${res.headers.get('location')}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const body = await res.json();
  if (body.error) throw new Error(`JSON-RPC error ${JSON.stringify(body.error)}`);
  return { status: res.status, result: body.result, decoded: parseInt(body.result, 16) };
}

async function echo(fetchFn) {
  const res = await fetchFn(ECHO_URL, { signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const { ip } = await res.json();
  return ip;
}

const { salt, ephemeral } = ipSalt();
if (ephemeral) console.log('note: RIPYU_IP_SALT not set; using an ephemeral salt, so this run\'s IP commitment cannot be re-verified later.');

// 1. Direct (clearnet) echo: the IP a service sees WITHOUT the mixnet. Masked.
let directIp;
await step('direct.echo', async () => {
  directIp = await echo(fetch);
  const m = maskIp(directIp, salt);
  return { ip: m.masked, ipSha256Salted: m.commitment };
});

// 2. Tunnel setup, timed on its own.
const opts = { disableCoverTraffic: false, disablePoissonTraffic: false, debug };
results.tunnelOpts = opts;
const keepAlive = setInterval(() => {}, 10_000);
const setup = await step('tunnel.setup', async () => {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`setupMixTunnel() did not settle within ${SETUP_DEADLINE_MS} ms`)), SETUP_DEADLINE_MS);
  });
  try {
    await Promise.race([setupMixTunnel(opts), deadline]);
  } finally {
    clearTimeout(timer);
  }
  return { state: await getTunnelState() };
});
clearInterval(keepAlive);

if (setup.ok) {
  // Second setup call: the notes say it rejects; the SDK typings say it is idempotent. Record which.
  await step('tunnel.setup.second-call', async () => {
    await setupMixTunnel(opts);
    return { behaviour: 'resolved (idempotent)' };
  });

  // 3. Mixnet echo: the exit IP is shown in full.
  await step('mixnet.echo', async () => {
    const ip = await echo(mixFetch);
    return { exitIp: ip, differsFromDirect: directIp ? ip !== directIp : 'unknown (direct echo failed)' };
  });

  // 4. BSC testnet over the mixnet.
  results.rpcHost = new URL(RPC).host;
  await step('mixnet.eth_chainId', () => rpc(mixFetch, 'eth_chainId'));
  await step('mixnet.eth_blockNumber', () => rpc(mixFetch, 'eth_blockNumber'));
  await step('mixnet.eth_blockNumber.2', () => rpc(mixFetch, 'eth_blockNumber'));
}

// Direct RPC calls for a first latency comparison (Phase 4 does this properly with N=20).
await step('direct.eth_chainId', () => rpc(fetch, 'eth_chainId'));
await step('direct.eth_blockNumber', () => rpc(fetch, 'eth_blockNumber'));

results.finishedAt = new Date().toISOString();
const s = results.steps;
results.acceptance = {
  exitIpDiffers: s['mixnet.echo']?.ok ? s['mixnet.echo'].differsFromDirect === true : 'FAILED',
  chainId97: s['mixnet.eth_chainId']?.ok ? s['mixnet.eth_chainId'].decoded === 97 : 'FAILED',
  tunnelSetupMs: s['tunnel.setup']?.ok ? s['tunnel.setup'].ms : 'FAILED',
};
console.log('\nSUMMARY', JSON.stringify(results.acceptance));
// Socket remotes can include the machine's own resolver/proxy addresses; they are local, not the public IP.
console.log(JSON.stringify(results, null, 2));

// Teardown: disconnect, then exit, because wasm timers keep the process alive.
try { await disconnectMixTunnel(); } catch (e) { console.log('disconnect error:', errInfo(e)); }
process.exit(0);
