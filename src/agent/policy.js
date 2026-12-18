// Deterministic payout rules. Same inputs, same plan: no clock reads except the UTC day passed in.
import fs from 'node:fs';
import { getAddress, isAddress } from 'viem';

export const TOKENS = Object.freeze(['BNB', 'WBNB']);

export class PolicyError extends Error {
  constructor(problems) {
    super(`policy/payees rejected:\n  - ${problems.join('\n  - ')}`);
    this.name = 'PolicyError';
    this.problems = problems;
  }
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * @param {unknown} p parsed ripyu.policy.json
 * @param {{ heartbeatSec: number, maxAgeSec?: number }} feed
 * @param {string} [network] the network this run is on ('bsc-testnet' or 'bsc-mainnet')
 */
export function validatePolicy(p, feed, network = 'bsc-testnet') {
  const problems = [];
  if (!p || typeof p !== 'object') throw new PolicyError(['policy must be an object']);
  if (p.network !== network) problems.push(`network must be "${network}" for this run (the policy says "${p.network}")`);
  if (!num(p.dailyCapUsd) || p.dailyCapUsd <= 0) problems.push('dailyCapUsd must be a positive number');
  if (!num(p.maxPriceAgeSec) || p.maxPriceAgeSec <= 0) problems.push('maxPriceAgeSec must be positive');
  else if (p.maxPriceAgeSec > (feed.maxAgeSec ?? feed.heartbeatSec)) problems.push(`maxPriceAgeSec ${p.maxPriceAgeSec} exceeds the feed's allowed age ${feed.maxAgeSec ?? feed.heartbeatSec} s`);
  if (!num(p.maxPriceMovePct) || p.maxPriceMovePct <= 0) problems.push('maxPriceMovePct must be positive');
  if (!Number.isInteger(p.maxConsecutiveRpcFailures) || p.maxConsecutiveRpcFailures < 1) problems.push('maxConsecutiveRpcFailures must be a positive integer');
  if (!num(p.maxGasPriceGwei) || p.maxGasPriceGwei <= 0) problems.push('maxGasPriceGwei must be positive');
  if (!Array.isArray(p.allowlist) || p.allowlist.length === 0) problems.push('allowlist must list at least one address');
  else for (const a of p.allowlist) if (!isAddress(a, { strict: false })) problems.push(`allowlist entry ${a} is not an address`);
  if (problems.length) throw new PolicyError(problems);
  return Object.freeze({ ...p, allowlist: Object.freeze(p.allowlist.map((a) => getAddress(a))) });
}

/** @param {unknown} list parsed payees.json */
export function validatePayees(list) {
  const problems = [];
  if (!Array.isArray(list) || list.length === 0) throw new PolicyError(['payees must be a non-empty array']);
  const seen = new Set();
  const out = list.map((x, i) => {
    const w = `payee #${i}`;
    if (!x || typeof x !== 'object') return problems.push(`${w}: must be an object`), null;
    for (const k of Object.keys(x)) if (!['address', 'usd', 'maxUsd', 'token', 'label'].includes(k)) problems.push(`${w}: unknown field "${k}"`);
    if (!isAddress(x.address, { strict: false })) problems.push(`${w}: address is not valid`);
    if (!num(x.usd) || x.usd <= 0) problems.push(`${w}: usd must be a positive number`);
    if (!num(x.maxUsd) || x.maxUsd <= 0) problems.push(`${w}: maxUsd must be a positive number`);
    else if (num(x.usd) && x.usd > x.maxUsd) problems.push(`${w}: usd ${x.usd} exceeds maxUsd ${x.maxUsd}`);
    const token = x.token ?? 'BNB';
    if (!TOKENS.includes(token)) problems.push(`${w}: token must be one of ${TOKENS.join(', ')}`);
    const address = isAddress(x.address, { strict: false }) ? getAddress(x.address) : x.address;
    const key = `${address}:${token}`;
    if (seen.has(key)) problems.push(`${w}: duplicate payee ${address} for ${token}`);
    seen.add(key);
    return { address, usd: x.usd, maxUsd: x.maxUsd, token, label: x.label ?? null };
  });
  if (problems.length) throw new PolicyError(problems);
  return out;
}

/**
 * Decide which payouts may run today.
 * Rules, in order: allowlist; one payout per payee and token per UTC day (re-running never pays twice);
 * per-payee cap (today's total to that address); daily cap across all payees.
 * @param {ReturnType<typeof validatePayees>} payees
 * @param {ReturnType<typeof validatePolicy>} policy
 * @param {{ payee: string, token: string, usd: number }[]} today payouts already pending or confirmed today
 */
export function planPayouts(payees, policy, today) {
  const allow = new Set(policy.allowlist);
  let spent = today.reduce((s, t) => s + t.usd, 0);
  const accepted = [];
  const rejected = [];
  for (const p of payees) {
    const reject = (reason) => rejected.push({ ...p, reason });
    if (!allow.has(p.address)) { reject('address is not on the policy allowlist'); continue; }
    if (today.some((t) => t.payee === p.address && t.token === p.token)) { reject('already paid (or pending) today'); continue; }
    const toPayee = today.filter((t) => t.payee === p.address).reduce((s, t) => s + t.usd, 0);
    if (toPayee + p.usd > p.maxUsd) { reject(`per-payee cap: ${toPayee} + ${p.usd} > maxUsd ${p.maxUsd}`); continue; }
    if (spent + p.usd > policy.dailyCapUsd) { reject(`daily cap: ${spent.toFixed(2)} + ${p.usd} > ${policy.dailyCapUsd}`); continue; }
    spent += p.usd;
    accepted.push(p);
  }
  return { accepted, rejected, plannedUsd: accepted.reduce((s, p) => s + p.usd, 0), todayUsdBefore: today.reduce((s, t) => s + t.usd, 0) };
}

/**
 * USD -> wei at a Chainlink answer, exact integer arithmetic (floor). usd is taken to 6 decimals.
 * @param {number} usd
 * @param {bigint} answer feed answer
 * @param {number} feedDecimals
 */
export function usdToWei(usd, answer, feedDecimals) {
  if (answer <= 0n) throw new Error('price must be positive');
  const micro = BigInt(Math.round(usd * 1e6));
  return (micro * 10n ** BigInt(18 + feedDecimals)) / (answer * 10n ** 6n);
}

export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
