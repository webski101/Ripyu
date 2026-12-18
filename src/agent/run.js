// Ripyu payout agent. BSC testnet by default; BSC mainnet only with all three mainnet flags.
//
//   npm run agent          pay today's payees (payees.json) under ripyu.policy.json, on testnet
//   npm run agent:dry      same checks, signs and hashes, sends nothing, journals nothing
//   npm run agent:mainnet -- --confirm-mainnet --max-spend-usd=<n>
//                          mainnet: payees.mainnet.json under ripyu.policy.mainnet.json, at most $n this run
//
// Every request goes through the Nym mixnet with the guard enforcing. The key comes from .env only
// (PRIVATE_KEY_TESTNET, or PRIVATE_KEY_MAINNET for mainnet) and is never logged.
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createPublicClient, http, parseAbi, encodeFunctionData, formatEther, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ECHO } from '../config.js';
import { selectNetwork, SpendCap, NetworkFlagError } from './network.js';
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
  console.error('the agent only runs with the guard enforcing: npm run agent');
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

const policy = validatePolicy(readJson(opt('policy', sel.mainnet ? 'ripyu.policy.mainnet.json' : 'ripyu.policy.json')), FEED, NET.name);
const payees = validatePayees(readJson(opt('payees', sel.mainnet ? 'payees.mainnet.json' : 'payees.json')));
const journal = new Journal(opt('journal', sel.journalFile));
const account = privateKeyToAccount(process.env[sel.keyVar]);
const MAX_GAS_PRICE_WEI = BigInt(Math.round(policy.maxGasPriceGwei * 1e9));
const breaker = new CircuitBreaker({ maxConsecutiveFailures: policy.maxConsecutiveRpcFailures, maxPriceMovePct: policy.maxPriceMovePct });

const run = { startedAt: new Date().toISOString(), dryRun: DRY, network: NET.name, maxSpendUsd: sel.maxSpendUsd, chainId: NET.chainId, agent: account.address, node: process.version, guard: { mode: guard.mode, profile: guard.profile, ledger: guard.ledger?.file ?? null }, steps: [], recovered: [], plan: null, payouts: [], stoppedBecause: null };
const log = (...m) => console.log(...m);
const ms = (t0) => Number((performance.now() - t0).toFixed(1));

async function step(name, fn) {
  const t0 = performance.now();
  try {
    const result = await fn();
    run.steps.push({ ...(result && typeof result === 'object' ? result : {}), name, ok: true, ms: ms(t0) }); // the step name wins over a result field called name
    log(`[ok]   ${name}${result ? ` ${JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}` : ''}`);
    return result;
  } catch (e) {
    run.steps.push({ name, ok: false, status: 'FAILED', ms: ms(t0), error: `${e.name}: ${e.message}` });
    log(`[FAIL] ${name}: ${e.name}: ${e.message}`);
    throw e;
  }
}

let rpc;
/** @type {SpendCap|null} mainnet only: what this run may still spend */
let cap = null;
let exitCode = 0;
try {
  await step('tunnel.setup', () => startTunnel());
  await step('mixnet.exit-ip', () => exitIpCheck(mixFetch, ECHO.ipify, log));

  const fetchFn = breakerFetch(mixFetch, breaker);
  rpc = createRpc({ url: NET.rpc, fetchFn });
  const client = createPublicClient({ chain: sel.chain, transport: http(NET.rpc, { fetchFn, timeout: MIXNET_TIMEOUT_MS }) });
  const sender = new Sender({ rpc, journal, account, chainId: NET.chainId, maxGasPriceWei: MAX_GAS_PRICE_WEI, explorer: NET.explorer, log: (m) => log(`       ${m}`) });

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
      if (sel.mainnet) {
        // Spend cap, worst case: every transaction's gas at the policy's maximum gas price, not today's.
        cap = new SpendCap(sel.maxSpendUsd, price.answer, price.decimals);
        const worst = value + txs * GAS_BOUND_PER_TX * MAX_GAS_PRICE_WEI;
        out.spendCap = { maxSpendUsd: sel.maxSpendUsd, worstCaseBnb: formatEther(worst), worstCaseUsd: Number(cap.usd(worst).toFixed(6)) };
        if (worst > cap.capWei) throw new Error(`spend cap: this plan could cost up to $${cap.usd(worst).toFixed(4)} (${formatEther(worst)} BNB, gas counted at ${policy.maxGasPriceGwei} gwei), above --max-spend-usd=${sel.maxSpendUsd}. Nothing was sent.`);
      }
      if (balance < need) throw new Error(`balance ${formatEther(balance)} ${CUR} < needed ${formatEther(need)} ${CUR} for ${account.address}. ${sel.mainnet ? 'Send it a little real BNB on BNB Smart Chain (BEP20).' : 'Fund it from a testnet faucet listed on docs.bnbchain.org.'}`);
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
      cap?.reserve((p.token === 'BNB' ? wei : 0n) + GAS_BOUND_PER_TX * MAX_GAS_PRICE_WEI, label);
      if (p.token === 'BNB') {
        result = await sender.submit({ to: p.address, value: wei }, meta, { dryRun: DRY });
      } else {
        const held = await client.readContract({ address: WBNB.address, abi: WBNB_ABI, functionName: 'balanceOf', args: [account.address] });
        if (held < wei) {
          cap?.reserve(wei - held + GAS_BOUND_PER_TX * MAX_GAS_PRICE_WEI, `wrap for ${label}`);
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

run.spendCap = cap?.summary() ?? null;
run.breaker = { open: breaker.openReason, events: breaker.events };
run.tunnel = tunnelInfo;
run.decisions = guard.counts;
run.finishedAt = new Date().toISOString();
fs.mkdirSync('report', { recursive: true });
const bigSafe = (_, v) => (typeof v === 'bigint' ? v.toString() : v);
const SUFFIX = sel.mainnet ? '-mainnet' : '';
const RUN_OUT = opt('run-out', `report/agent-run${SUFFIX}${DRY ? '-dry' : ''}.json`);
const PAYOUTS_OUT = `report/payouts${SUFFIX}.json`;
const keptFailure = writeRunFile(RUN_OUT, run, exitCode !== 0);
if (keptFailure) log(`failed run kept in ${keptFailure}`);

if (!DRY) {
  // All confirmed payouts in the journal (every run so far), with explorer links.
  const all = [...journal.transactions().values()].filter((t) => t.from === account.address && t.chainId === NET.chainId);
  const payouts = all.filter((t) => t.kind === 'payout').map((t) => ({ day: t.day, payee: t.payee, token: t.token, usd: t.usd, amountWei: t.amountWei, priceAnswer: t.priceAnswer, status: t.status, txHash: t.txHash, explorerUrl: t.explorerUrl, blockNumber: t.blockNumber ?? null, reason: t.reason ?? null }));
  const wraps = all.filter((t) => t.kind === 'wrap').map((t) => ({ day: t.day, amountWei: t.amountWei, status: t.status, txHash: t.txHash, explorerUrl: t.explorerUrl, blockNumber: t.blockNumber ?? null }));
  const jv = verifyLedger(journal.file);
  fs.writeFileSync(PAYOUTS_OUT, `${JSON.stringify({ network: NET.name, chainId: NET.chainId, agent: account.address, confirmed: payouts.filter((p) => p.status === 'confirmed').length, payouts, wraps, journal: { file: sel.journalFile, verified: jv.ok, entries: jv.entries, rootHash: jv.rootHash } }, null, 2)}\n`);
  log(`\nconfirmed payouts in journal: ${payouts.filter((p) => p.status === 'confirmed').length}`);
  for (const p of payouts) log(`  ${p.status.padEnd(9)} ${p.token.padEnd(4)} $${p.usd} -> ${p.payee}  ${p.explorerUrl}`);
}
log(`\nwrote ${RUN_OUT}${DRY ? '' : ` and ${PAYOUTS_OUT}`}; decisions this run: ${JSON.stringify(guard.counts)}`);
await stopTunnelAndExit(exitCode);
