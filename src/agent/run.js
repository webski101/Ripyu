// Ripyu payout agent (Phase 3: BSC testnet).
//
//   npm run agent          pay today's payees (payees.json) under ripyu.policy.json
//   npm run agent:dry      same checks, signs and hashes, sends nothing, journals nothing
//
// Every request goes through the Nym mixnet with the guard enforcing. The only key used is
// PRIVATE_KEY_TESTNET from .env; it is never logged. Mainnet is refused in this phase.
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createPublicClient, http, parseAbi, encodeFunctionData, formatEther, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';
import { BSC_TESTNET, ECHO } from '../config.js';
import { currentGuard } from '../guard/guard.js';
import { verifyLedger } from '../guard/ledger.js';
import { startTunnel, mixFetch, stopTunnelAndExit, tunnelInfo } from '../mixnet/tunnel.js';
import { MIXNET_TIMEOUT_MS } from '../chain/clients.js';
import { verifyFeed, readBnbUsd } from '../chain/price.js';
import { CircuitBreaker, breakerFetch, createRpc, BreakerOpen } from '../chain/rpc.js';
import { Sender } from '../chain/payout.js';
import { Journal, utcDay } from './journal.js';
import { validatePolicy, validatePayees, planPayouts, usdToWei, readJson } from './policy.js';
import { loadDotEnv } from '../util/env.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, dflt) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? dflt;

if (flag('mainnet') || flag('confirm-mainnet')) {
  console.error('mainnet is not enabled in this build (Phase 6 adds it behind --mainnet --confirm-mainnet --max-spend-usd=<n>). Nothing was sent.');
  process.exit(2);
}
const guard = currentGuard();
if (!guard || guard.mode !== 'enforce') {
  console.error('the agent only runs with the guard enforcing: npm run agent');
  process.exit(2);
}
loadDotEnv();
if (!/^0x[0-9a-fA-F]{64}$/.test(process.env.PRIVATE_KEY_TESTNET ?? '')) {
  console.error('PRIVATE_KEY_TESTNET is missing or malformed in .env (run: npm run init-env)');
  process.exit(2);
}

const DRY = flag('dry-run');
const NET = BSC_TESTNET;
const FEED = NET.feeds.bnbUsd;
const WBNB = NET.tokens.WBNB;
const WBNB_ABI = parseAbi([
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function deposit() payable',
  'function transfer(address to, uint256 value) returns (bool)',
]);
/** Upper bound for one transaction's gas when budgeting (a native transfer uses 21000). */
const GAS_BOUND_PER_TX = 100_000n;

const policy = validatePolicy(readJson(opt('policy', 'ripyu.policy.json')), FEED);
const payees = validatePayees(readJson(opt('payees', 'payees.json')));
const journal = new Journal(opt('journal', 'state/journal-bsc-testnet.jsonl'));
const account = privateKeyToAccount(process.env.PRIVATE_KEY_TESTNET);
const breaker = new CircuitBreaker({ maxConsecutiveFailures: policy.maxConsecutiveRpcFailures, maxPriceMovePct: policy.maxPriceMovePct });

const run = { startedAt: new Date().toISOString(), dryRun: DRY, network: policy.network, chainId: NET.chainId, agent: account.address, node: process.version, guard: { mode: guard.mode, profile: guard.profile, ledger: guard.ledger?.file ?? null }, steps: [], recovered: [], plan: null, payouts: [], stoppedBecause: null };
const log = (...m) => console.log(...m);
const ms = (t0) => Number((performance.now() - t0).toFixed(1));

async function step(name, fn) {
  const t0 = performance.now();
  try {
    const result = await fn();
    run.steps.push({ name, ok: true, ms: ms(t0), ...(result && typeof result === 'object' ? result : {}) });
    log(`[ok]   ${name}${result ? ` ${JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}` : ''}`);
    return result;
  } catch (e) {
    run.steps.push({ name, ok: false, status: 'FAILED', ms: ms(t0), error: `${e.name}: ${e.message}` });
    log(`[FAIL] ${name}: ${e.name}: ${e.message}`);
    throw e;
  }
}

let rpc;
let exitCode = 0;
try {
  await step('tunnel.setup', () => startTunnel());
  await step('mixnet.exit-ip', async () => {
    // A read-only echo, so one retry is safe. A first failure is kept in the result, not hidden.
    const failures = [];
    for (let attempt = 1; ; attempt += 1) {
      try {
        const res = await mixFetch(ECHO.ipify, { signal: AbortSignal.timeout(90_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const exitIp = (await res.json()).ip; // the mixnet exit's IP: shown in full, it is not ours
        return failures.length ? { exitIp, attempts: attempt, failures } : { exitIp };
      } catch (e) {
        failures.push(`${e.name}: ${e.message}`);
        if (attempt >= 2) throw e;
        log(`[retry] mixnet.exit-ip: attempt ${attempt} failed (${e.name}: ${e.message}); trying once more`);
      }
    }
  });

  const fetchFn = breakerFetch(mixFetch, breaker);
  rpc = createRpc({ url: NET.rpc, fetchFn });
  const client = createPublicClient({ chain: bscTestnet, transport: http(NET.rpc, { fetchFn, timeout: MIXNET_TIMEOUT_MS }) });
  const sender = new Sender({ rpc, journal, account, chainId: NET.chainId, maxGasPriceWei: BigInt(Math.round(policy.maxGasPriceGwei * 1e9)), explorer: NET.explorer, log: (m) => log(`       ${m}`) });

  await step('rpc.eth_chainId', async () => {
    const id = Number(BigInt(await rpc.call('eth_chainId')));
    if (id !== NET.chainId) throw new Error(`chain id ${id}, expected ${NET.chainId}`);
    return { chainId: id };
  });
  await step('feed.verify', () => verifyFeed(client, FEED));

  // 1. Finish anything an earlier run left unresolved, before signing anything new.
  run.recovered = await step('journal.recover', async () => ({ results: await sender.recover() })).then((r) => r.results);
  const unresolved = journal.pending().filter((t) => t.from === account.address);
  if (unresolved.length) {
    run.stoppedBecause = `${unresolved.length} earlier transaction(s) still unresolved (${unresolved.map((t) => t.txHash).join(', ')}); no new payouts until they settle. Run again later.`;
    throw new Error(run.stoppedBecause);
  }

  // 2. Plan under the policy.
  const today = journal.payoutsOn(utcDay()).map((t) => ({ payee: t.payee, token: t.token, usd: t.usd }));
  const plan = planPayouts(payees, policy, today);
  run.plan = { day: utcDay(), ...plan };
  log(`plan: ${plan.accepted.length} payout(s), $${plan.plannedUsd.toFixed(2)} (already today $${plan.todayUsdBefore.toFixed(2)}, cap $${policy.dailyCapUsd})`);
  for (const r of plan.rejected) log(`       skip ${r.address} ${r.token} $${r.usd}: ${r.reason}`);
  if (plan.accepted.length === 0) {
    run.stoppedBecause = 'nothing to pay today';
  } else {
    const feed = { ...FEED, heartbeatSec: policy.maxPriceAgeSec };
    const readPrice = async () => {
      const p = await readBnbUsd(client, feed);
      breaker.price(p.usd);
      return p;
    };

    // 3. One budget check for the whole plan before anything is sent.
    const price = await step('feed.latestRoundData', readPrice);
    const needsWbnb = plan.accepted.some((p) => p.token === 'WBNB');
    if (needsWbnb) {
      await step('wbnb.verify', async () => {
        const code = await rpc.call('eth_getCode', [WBNB.address, 'latest']);
        const [name, symbol, decimals] = await Promise.all(['name', 'symbol', 'decimals'].map((functionName) => client.readContract({ address: WBNB.address, abi: WBNB_ABI, functionName })));
        if (code === '0x' || name !== WBNB.name || symbol !== WBNB.symbol || decimals !== WBNB.decimals) throw new Error(`WBNB at ${WBNB.address} is not what config.js says (name ${name}, symbol ${symbol}, decimals ${decimals}, code ${(code.length - 2) / 2} bytes)`);
        return { address: WBNB.address, name, symbol, decimals, codeBytes: (code.length - 2) / 2 };
      });
    }
    const budget = await step('budget.check', async () => {
      const [balance, gasPrice, wbnbBalance] = await Promise.all([
        client.getBalance({ address: account.address }),
        sender.gasPrice(),
        needsWbnb ? client.readContract({ address: WBNB.address, abi: WBNB_ABI, functionName: 'balanceOf', args: [account.address] }) : 0n,
      ]);
      let value = 0n;
      let wbnbNeeded = 0n;
      let txs = 0n;
      for (const p of plan.accepted) {
        const wei = usdToWei(p.usd, price.answer, price.decimals);
        if (p.token === 'BNB') { value += wei; txs += 1n; } else { wbnbNeeded += wei; txs += 1n; }
      }
      const wrap = wbnbNeeded > wbnbBalance ? wbnbNeeded - wbnbBalance : 0n;
      if (wrap > 0n) { value += wrap; txs += 1n; }
      const gas = txs * GAS_BOUND_PER_TX * gasPrice;
      const need = value + gas;
      const out = { balanceBnb: formatEther(balance), needBnb: formatEther(need), valueBnb: formatEther(value), gasBoundBnb: formatEther(gas), wrapBnb: formatEther(wrap), txs: Number(txs), priceUsd: price.usd };
      if (balance < need) throw new Error(`balance ${formatEther(balance)} tBNB < needed ${formatEther(need)} tBNB for ${account.address}. Fund it from a testnet faucet listed on docs.bnbchain.org.`);
      return out;
    });
    run.budget = budget;

    // 4. Pay, one at a time; each payout re-reads the price and must confirm before the next.
    for (const p of plan.accepted) {
      const label = `${p.token} $${p.usd} -> ${p.address}`;
      const px = await readPrice();
      const wei = usdToWei(p.usd, px.answer, px.decimals);
      const meta = { kind: 'payout', payee: p.address, token: p.token, usd: p.usd, priceAnswer: px.answer.toString(), priceRoundId: px.roundId.toString(), priceAgeSec: px.ageSec, amountWei: wei.toString() };
      log(`pay  ${label} = ${formatEther(wei)} ${p.token} at $${px.usd}`);
      const entry = { ...p, amount: formatEther(wei), priceUsd: px.usd, txs: [] };
      run.payouts.push(entry);
      let result;
      if (p.token === 'BNB') {
        result = await sender.submit({ to: p.address, value: wei }, meta, { dryRun: DRY });
      } else {
        const held = await client.readContract({ address: WBNB.address, abi: WBNB_ABI, functionName: 'balanceOf', args: [account.address] });
        if (held < wei) {
          const wrap = await sender.submit({ to: WBNB.address, value: wei - held, data: encodeFunctionData({ abi: WBNB_ABI, functionName: 'deposit' }) }, { kind: 'wrap', token: 'WBNB', for: p.address, amountWei: (wei - held).toString() }, { dryRun: DRY });
          entry.txs.push({ kind: 'wrap', ...wrap });
          log(`       wrap ${wrap.status} ${wrap.url ?? wrap.txHash}`);
          if (DRY) { entry.note = 'dry run: the WBNB transfer is signed only after the wrap confirms'; continue; }
          if (wrap.status !== 'confirmed') { run.stoppedBecause = `wrap for ${label} is ${wrap.status}`; break; }
        }
        result = await sender.submit({ to: WBNB.address, data: encodeFunctionData({ abi: WBNB_ABI, functionName: 'transfer', args: [getAddress(p.address), wei] }) }, meta, { dryRun: DRY });
      }
      entry.txs.push({ kind: 'payout', ...result });
      entry.status = result.status;
      log(`       ${result.status} ${result.url ?? result.txHash}${result.reason ? ` (${result.reason})` : ''}`);
      if (!DRY && result.status !== 'confirmed') { run.stoppedBecause = `payout ${label} is ${result.status}`; break; }
    }
  }
} catch (e) {
  exitCode = 1;
  run.error = `${e.name}: ${e.message}`;
  if (e instanceof BreakerOpen) run.stoppedBecause = e.message;
  console.error(`stopped: ${run.error}`);
} finally {
  // Sends are never aborted: give any still in flight time to finish before the tunnel closes.
  if (rpc) run.sendsStillInFlightAtExit = await rpc.settle(120_000);
}

run.breaker = { open: breaker.openReason, events: breaker.events };
run.tunnel = tunnelInfo;
run.decisions = guard.counts;
run.finishedAt = new Date().toISOString();
fs.mkdirSync('report', { recursive: true });
const bigSafe = (_, v) => (typeof v === 'bigint' ? v.toString() : v);
const RUN_OUT = opt('run-out', DRY ? 'report/agent-run-dry.json' : 'report/agent-run.json');
fs.writeFileSync(RUN_OUT, `${JSON.stringify(run, bigSafe, 2)}\n`);

if (!DRY) {
  // All confirmed payouts in the journal (every run so far), with explorer links.
  const all = [...journal.transactions().values()].filter((t) => t.from === account.address && t.chainId === NET.chainId);
  const payouts = all.filter((t) => t.kind === 'payout').map((t) => ({ day: t.day, payee: t.payee, token: t.token, usd: t.usd, amountWei: t.amountWei, priceAnswer: t.priceAnswer, status: t.status, txHash: t.txHash, explorerUrl: t.explorerUrl, blockNumber: t.blockNumber ?? null, reason: t.reason ?? null }));
  const wraps = all.filter((t) => t.kind === 'wrap').map((t) => ({ day: t.day, amountWei: t.amountWei, status: t.status, txHash: t.txHash, explorerUrl: t.explorerUrl, blockNumber: t.blockNumber ?? null }));
  const jv = verifyLedger(journal.file);
  fs.writeFileSync('report/payouts.json', `${JSON.stringify({ network: policy.network, chainId: NET.chainId, agent: account.address, confirmed: payouts.filter((p) => p.status === 'confirmed').length, payouts, wraps, journal: { file: 'state/journal-bsc-testnet.jsonl', verified: jv.ok, entries: jv.entries, rootHash: jv.rootHash } }, null, 2)}\n`);
  log(`\nconfirmed payouts in journal: ${payouts.filter((p) => p.status === 'confirmed').length}`);
  for (const p of payouts) log(`  ${p.status.padEnd(9)} ${p.token.padEnd(4)} $${p.usd} -> ${p.payee}  ${p.explorerUrl}`);
}
log(`\nwrote ${RUN_OUT}${DRY ? '' : ' and report/payouts.json'}; decisions this run: ${JSON.stringify(guard.counts)}`);
await stopTunnelAndExit(exitCode);
