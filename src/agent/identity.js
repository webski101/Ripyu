// Ripyu agent identity: register the payout agent in the official ERC-8004 Identity Registry on
// BSC (testnet by default), with its whole registration file on-chain (a base64 data: URI).
//
//   npm run identity       register once, then keep the agentURI in step with ripyu.identity.json
//   npm run identity:dry   same checks; simulates register() and signs, sends nothing
//   npm run identity:mainnet -- --confirm-mainnet --max-spend-usd=<n>
//                          the same on BSC mainnet, gas at most $n this run
//
// Same rules as the payout agent: the guard enforces, every request goes through the Nym mixnet,
// the key comes only from .env, and transactions go through the same write-ahead journal as the
// payouts of that network so nonces never collide with payouts and nothing is sent twice.
// Re-running is safe: an agent that is registered and up to date sends nothing.
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createPublicClient, http, encodeFunctionData, formatEther, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ECHO } from '../config.js';
import { selectNetwork, SpendCap, NetworkFlagError } from './network.js';
import { verifyFeed, readBnbUsd } from '../chain/price.js';
import { currentGuard } from '../guard/guard.js';
import { startTunnel, mixFetch, stopTunnelAndExit, tunnelInfo } from '../mixnet/tunnel.js';
import { MIXNET_TIMEOUT_MS } from '../chain/clients.js';
import { CircuitBreaker, breakerFetch, createRpc, BreakerOpen } from '../chain/rpc.js';
import { Sender } from '../chain/payout.js';
import { IDENTITY_ABI, verifyRegistry, registrationFile, toDataUri, agentIdFromReceipt, agentRegistryId, validateProfile } from '../chain/identity.js';
import { Journal } from './journal.js';
import { validatePolicy, readJson } from './policy.js';
import { loadDotEnv } from '../util/env.js';
import { exitIpCheck } from './exit-ip.js';
import { writeRunFile } from '../util/run-file.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, dflt) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? dflt;

let sel;
try {
  sel = selectNetwork(args);
} catch (e) {
  if (!(e instanceof NetworkFlagError)) throw e;
  console.error(e.message);
  process.exit(2);
}
const guard = currentGuard();
if (!guard || guard.mode !== 'enforce') {
  console.error('identity only runs with the guard enforcing: npm run identity');
  process.exit(2);
}
loadDotEnv();
if (!/^0x[0-9a-fA-F]{64}$/.test(process.env[sel.keyVar] ?? '')) {
  console.error(`${sel.keyVar} is missing or malformed in .env (run: npm run init-env${sel.mainnet ? ' -- --mainnet' : ''})`);
  process.exit(2);
}

const DRY = flag('dry-run');
const NET = sel.net;
const CUR = NET.currency;
const REG = NET.identityRegistry;
const REGISTRY = getAddress(REG.address);
/** Gas bound for the budget check: register() measured at ~109k, a ~2 KB agentURI at ~1.6M. */
const GAS_BOUND = 2_500_000n;

const policy = validatePolicy(readJson(opt('policy', sel.mainnet ? 'ripyu.policy.mainnet.json' : 'ripyu.policy.json')), NET.feeds.bnbUsd, NET.name);
const profile = validateProfile(readJson(opt('profile', 'ripyu.identity.json')));
const journal = new Journal(opt('journal', sel.journalFile));
const account = privateKeyToAccount(process.env[sel.keyVar]);
const MAX_GAS_PRICE_WEI = BigInt(Math.round(policy.maxGasPriceGwei * 1e9));
const breaker = new CircuitBreaker({ maxConsecutiveFailures: policy.maxConsecutiveRpcFailures, maxPriceMovePct: policy.maxPriceMovePct });
const OUT = opt('out', `report/identity${sel.mainnet ? '-mainnet' : ''}${DRY ? '-dry' : ''}.json`);

const run = { startedAt: new Date().toISOString(), dryRun: DRY, network: NET.name, maxSpendUsd: sel.maxSpendUsd, chainId: NET.chainId, registry: REGISTRY, agentRegistry: agentRegistryId(NET.chainId, REGISTRY), owner: account.address, guard: { mode: guard.mode, profile: guard.profile, ledger: guard.ledger?.file ?? null }, steps: [], agentId: null, txs: [], stoppedBecause: null };
const log = (...m) => console.log(...m);
const ms = (t0) => Number((performance.now() - t0).toFixed(1));
const bigSafe = (_, v) => (typeof v === 'bigint' ? v.toString() : v);

async function step(name, fn) {
  const t0 = performance.now();
  try {
    const result = await fn();
    run.steps.push({ ...(result && typeof result === 'object' ? result : {}), name, ok: true, ms: ms(t0) }); // the step name wins over a result field called name
    log(`[ok]   ${name}${result ? ` ${JSON.stringify(result, bigSafe)}` : ''}`);
    return result;
  } catch (e) {
    run.steps.push({ name, ok: false, status: 'FAILED', ms: ms(t0), error: `${e.name}: ${e.message}` });
    log(`[FAIL] ${name}: ${e.name}: ${e.message}`);
    throw e;
  }
}

/** Identity facts this owner already journaled for this registry. */
const identityEntries = () => journal.entries().filter((e) => e.journal === 'identity' && e.registry === REGISTRY && e.chainId === NET.chainId && e.owner === account.address);
/** Identity transactions of this owner, newest last. */
const identityTxs = (kind) => [...journal.transactions().values()].filter((t) => t.kind === kind && t.from === account.address && t.chainId === NET.chainId && getAddress(t.to) === REGISTRY);

let rpc;
let cap = null;
let exitCode = 0;
try {
  await step('tunnel.setup', () => startTunnel());
  await step('mixnet.exit-ip', () => exitIpCheck(mixFetch, ECHO.ipify, log));

  const fetchFn = breakerFetch(mixFetch, breaker);
  rpc = createRpc({ url: NET.rpc, fetchFn });
  const client = createPublicClient({ chain: sel.chain, transport: http(NET.rpc, { fetchFn, timeout: MIXNET_TIMEOUT_MS }) });
  const sender = new Sender({ rpc, journal, account, chainId: NET.chainId, maxGasPriceWei: MAX_GAS_PRICE_WEI, explorer: NET.explorer, log: (m) => log(`       ${m}`) });
  const read = (functionName, fnArgs = []) => client.readContract({ address: REGISTRY, abi: IDENTITY_ABI, functionName, args: fnArgs });

  await step('rpc.eth_chainId', async () => {
    const id = Number(BigInt(await rpc.call('eth_chainId')));
    if (id !== NET.chainId) throw new Error(`chain id ${id}, expected ${NET.chainId}`);
    return { chainId: id };
  });
  await step('registry.verify', () => verifyRegistry(client, REG, NET.chainId));
  if (sel.mainnet) {
    // The spend cap is in USD, so mainnet reads the BNB/USD price first (testnet gas has no price).
    const FEED = NET.feeds.bnbUsd;
    await step('feed.verify', () => verifyFeed(client, FEED));
    const price = await step('feed.latestRoundData', () => readBnbUsd(client, { ...FEED, heartbeatSec: policy.maxPriceAgeSec }));
    cap = new SpendCap(sel.maxSpendUsd, price.answer, price.decimals);
  }

  // 1. Finish any transaction an earlier run (payout or identity) left unresolved.
  await step('journal.recover', async () => ({ results: await sender.recover() }));
  const unresolved = journal.pending().filter((t) => t.from === account.address);
  if (unresolved.length) {
    run.stoppedBecause = `${unresolved.length} earlier transaction(s) still unresolved; run again later.`;
    throw new Error(run.stoppedBecause);
  }

  /** Balance check for one transaction; on mainnet it also reserves its worst-case gas under the spend cap. */
  const budget = async (what) => {
    const [balance, gasPrice] = await Promise.all([client.getBalance({ address: account.address }), sender.gasPrice()]);
    const need = GAS_BOUND * gasPrice;
    if (balance < need) throw new Error(`balance ${formatEther(balance)} ${CUR} < ${formatEther(need)} ${CUR} gas bound for ${account.address}`);
    // Worst case: the gas bound at the policy's maximum gas price, not today's.
    cap?.reserve(GAS_BOUND * MAX_GAS_PRICE_WEI, what);
    return { balanceBnb: formatEther(balance), gasBoundBnb: formatEther(need), gasPriceGwei: Number(gasPrice) / 1e9, ...(cap ? { spendCap: cap.summary() } : {}) };
  };

  // 2. Which agentId is ours? From the journal, else from a confirmed register() receipt, else register now.
  let agentId = identityEntries().filter((e) => e.event === 'registered').map((e) => BigInt(e.agentId)).at(-1) ?? null;
  if (agentId === null) {
    const done = identityTxs('identity-register').filter((t) => t.status === 'confirmed').at(-1);
    if (done) {
      agentId = await step('identity.from-receipt', async () => {
        const receipt = await rpc.call('eth_getTransactionReceipt', [done.txHash]);
        const id = agentIdFromReceipt(receipt, REGISTRY, account.address);
        if (id === null) throw new Error(`no Registered event for ${account.address} in ${done.txHash}`);
        journal.append({ journal: 'identity', event: 'registered', registry: REGISTRY, chainId: NET.chainId, owner: account.address, agentId: id.toString(), txHash: done.txHash });
        return { agentId: id, txHash: done.txHash };
      }).then((r) => r.agentId);
    }
  }

  if (agentId === null) {
    const data = encodeFunctionData({ abi: IDENTITY_ABI, functionName: 'register', args: [] });
    if (DRY) {
      const predicted = await step('identity.simulate-register', async () => ({ predictedAgentId: (await client.simulateContract({ account: account.address, address: REGISTRY, abi: IDENTITY_ABI, functionName: 'register', args: [] })).result }));
      const file = registrationFile(profile, { agentId: predicted.predictedAgentId, chainId: NET.chainId, registry: REGISTRY });
      run.file = file;
      run.agentURIBytes = toDataUri(file).length;
      const signed = await sender.submit({ to: REGISTRY, data }, { kind: 'identity-register' }, { dryRun: true });
      run.txs.push({ kind: 'identity-register', ...signed });
      log(`       register() signed, not sent: ${signed.txHash}`);
      log(`       the agentURI would be ${run.agentURIBytes} bytes: ${JSON.stringify(file)}`);
      run.stoppedBecause = 'dry run: not registered; setAgentURI is signed only after register() confirms';
    } else {
      run.budget = await step('budget.check', () => budget('register()'));
      const r = await sender.submit({ to: REGISTRY, data }, { kind: 'identity-register', registry: REGISTRY });
      run.txs.push({ kind: 'identity-register', ...r });
      log(`       register() ${r.status} ${r.url ?? r.txHash}`);
      if (r.status !== 'confirmed') {
        run.stoppedBecause = `register() is ${r.status}${r.reason ? `: ${r.reason}` : ''}`;
        throw new Error(run.stoppedBecause);
      }
      agentId = await step('identity.from-receipt', async () => {
        const receipt = await rpc.call('eth_getTransactionReceipt', [r.txHash]);
        const id = agentIdFromReceipt(receipt, REGISTRY, account.address);
        if (id === null) throw new Error(`no Registered event for ${account.address} in ${r.txHash}`);
        journal.append({ journal: 'identity', event: 'registered', registry: REGISTRY, chainId: NET.chainId, owner: account.address, agentId: id.toString(), txHash: r.txHash });
        return { agentId: id, txHash: r.txHash };
      }).then((x) => x.agentId);
    }
  }

  if (agentId !== null) {
    run.agentId = agentId.toString();
    await step('identity.owner', async () => {
      const owner = await read('ownerOf', [agentId]);
      if (getAddress(owner) !== account.address) throw new Error(`agentId ${agentId} is owned by ${owner}, not ${account.address}`);
      return { agentId, owner };
    });

    // 3. Keep the on-chain registration file equal to ripyu.identity.json.
    const file = registrationFile(profile, { agentId, chainId: NET.chainId, registry: REGISTRY });
    const uri = toDataUri(file);
    run.file = file;
    run.agentURIBytes = uri.length;
    const current = await read('tokenURI', [agentId]);
    if (current === uri) {
      log(`       agentURI already up to date (${uri.length} bytes)`);
    } else {
      const data = encodeFunctionData({ abi: IDENTITY_ABI, functionName: 'setAgentURI', args: [agentId, uri] });
      if (!DRY) run.budget = await step('budget.check', () => budget('setAgentURI'));
      const r = await sender.submit({ to: REGISTRY, data }, { kind: 'identity-uri', registry: REGISTRY, agentId: agentId.toString() }, { dryRun: DRY });
      run.txs.push({ kind: 'identity-uri', ...r });
      log(`       setAgentURI ${r.status} ${r.url ?? r.txHash}`);
      if (!DRY && r.status !== 'confirmed') {
        run.stoppedBecause = `setAgentURI is ${r.status}${r.reason ? `: ${r.reason}` : ''}`;
        throw new Error(run.stoppedBecause);
      }
    }

    // 4. Read it back from the chain: what anyone resolving agentId sees.
    if (!DRY) {
      run.onChain = await step('identity.verify', async () => {
        const [uriNow, wallet] = await Promise.all([read('tokenURI', [agentId]), read('getAgentWallet', [agentId])]);
        if (uriNow !== uri) throw new Error('tokenURI on-chain differs from the registration file just set');
        return { agentId, tokenURIMatches: true, agentWallet: wallet, agentURIBytes: uriNow.length };
      });
    }
  }
} catch (e) {
  exitCode = 1;
  run.stoppedBecause ??= `${e.name}: ${e.message}`;
  if (e instanceof BreakerOpen) log(`circuit breaker: ${e.message}`);
  log(`stopped: ${run.stoppedBecause}`);
} finally {
  if (rpc) {
    const left = await rpc.settle(120_000);
    if (left) log(`warning: ${left} send(s) still in flight at exit; the journal has them for the next run`);
  }
}

// All identity transactions in the journal, with explorer links (every run so far).
const all = [...journal.transactions().values()].filter((t) => t.from === account.address && t.chainId === NET.chainId && String(t.kind).startsWith('identity-'));
run.history = all.map((t) => ({ kind: t.kind, status: t.status, txHash: t.txHash, explorerUrl: t.explorerUrl, blockNumber: t.blockNumber ?? null }));
run.spendCap = cap?.summary() ?? null;
run.tunnel = tunnelInfo;
run.decisions = guard.counts;
run.finishedAt = new Date().toISOString();
fs.mkdirSync('report', { recursive: true });
const keptFailure = writeRunFile(OUT, run, exitCode !== 0);
if (keptFailure) log(`failed run kept in ${keptFailure}`);
log(`\nwrote ${OUT}; agentId ${run.agentId ?? 'none yet'} in ${run.agentRegistry}; decisions this run: ${JSON.stringify(guard.counts)}`);
await stopTunnelAndExit(exitCode);
