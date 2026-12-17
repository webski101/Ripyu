// Phase 1: run the agent's network flow with the guard in OBSERVE mode.
//
//   npm run observe
//
// Every egress attempt is decided and written to ledger/observe.jsonl, nothing is blocked.
// The flow: tunnel setup, exit-IP echo through the mixnet, then the agent's BSC testnet reads
// (chain id, block, Chainlink BNB/USD feed check + price, gas price, and balance and nonce if
// PRIVATE_KEY_TESTNET is set). Phase 3 adds signing and broadcast to the same RPC flow.
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { privateKeyToAccount } from 'viem/accounts';
import { BSC_TESTNET, ECHO } from '../src/config.js';
import { currentGuard } from '../src/guard/guard.js';
import { startTunnel, mixFetch, stopTunnelAndExit, tunnelInfo } from '../src/mixnet/tunnel.js';
import { testnetPublicClient } from '../src/chain/clients.js';
import { verifyFeed, readBnbUsd } from '../src/chain/price.js';
import { loadDotEnv } from '../src/util/env.js';

const guard = currentGuard();
if (!guard || guard.mode !== 'observe') {
  console.error('run with the guard in observe mode: npm run observe');
  process.exit(2);
}
loadDotEnv();

const out = { startedAt: new Date().toISOString(), node: process.version, mode: guard.mode, profile: guard.profile, steps: {} };
const ms = (t0) => Number((performance.now() - t0).toFixed(1));
const jsonSafe = (v) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)));

async function step(name, fn) {
  const t0 = performance.now();
  try {
    out.steps[name] = { ok: true, ms: 0, ...jsonSafe(await fn()) };
  } catch (e) {
    out.steps[name] = { ok: false, status: 'FAILED', error: String(e?.message ?? e) };
  }
  out.steps[name].ms = ms(t0);
  console.log(`[${name}]`, JSON.stringify(out.steps[name]));
  return out.steps[name];
}

const setup = await step('tunnel.setup', async () => ({ ...(await startTunnel()) }));
if (setup.ok) {
  await step('mixnet.echo.ipify', async () => {
    const res = await mixFetch(ECHO.ipify, { signal: AbortSignal.timeout(90_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { exitIp: (await res.json()).ip };
  });
  const client = testnetPublicClient();
  await step('rpc.eth_chainId', async () => {
    const id = await client.getChainId();
    if (id !== BSC_TESTNET.chainId) throw new Error(`chainId ${id}, expected ${BSC_TESTNET.chainId}`);
    return { chainId: id };
  });
  await step('rpc.eth_blockNumber', async () => ({ block: await client.getBlockNumber() }));
  await step('feed.verify', () => verifyFeed(client, BSC_TESTNET.feeds.bnbUsd));
  await step('feed.latestRoundData', () => readBnbUsd(client, BSC_TESTNET.feeds.bnbUsd));
  await step('rpc.eth_gasPrice', async () => ({ gasPriceWei: await client.getGasPrice() }));
  if (process.env.PRIVATE_KEY_TESTNET) {
    const { address } = privateKeyToAccount(process.env.PRIVATE_KEY_TESTNET);
    await step('rpc.eth_getBalance', async () => ({ address, wei: await client.getBalance({ address }) }));
    await step('rpc.eth_getTransactionCount', async () => ({ address, nonce: await client.getTransactionCount({ address, blockTag: 'pending' }) }));
  } else {
    console.log('note: PRIVATE_KEY_TESTNET not set in .env; balance and nonce reads skipped.');
  }
}

out.tunnel = tunnelInfo;
out.finishedAt = new Date().toISOString();
out.ledgerDecisions = guard.counts;
fs.mkdirSync('report', { recursive: true });
fs.writeFileSync('report/observe-run.json', `${JSON.stringify(out, null, 2)}\n`);
console.log('\nwrote report/observe-run.json; decisions this run:', JSON.stringify(guard.counts));
await stopTunnelAndExit(Object.values(out.steps).every((s) => s.ok) ? 0 : 1);
