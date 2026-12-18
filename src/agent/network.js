// Which chain a run uses, from its command-line flags. Testnet unless all three mainnet flags are given:
//   --mainnet --confirm-mainnet --max-spend-usd=<n>
// The spend cap is per run: the value sent plus the worst-case gas, in USD at the feed price, checked
// before anything is signed and again before every transaction.
import { bsc, bscTestnet } from 'viem/chains';
import { BSC_MAINNET, BSC_TESTNET } from '../config.js';

export class NetworkFlagError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NetworkFlagError';
  }
}

/** Highest per-run cap the CLI accepts. Ripyu's mainnet runs are demonstrations, not a treasury. */
export const MAX_SPEND_USD_LIMIT = 10;

/**
 * @param {string[]} args process.argv.slice(2)
 * @returns {{ net: typeof BSC_TESTNET | typeof BSC_MAINNET, chain: import('viem').Chain, mainnet: boolean, maxSpendUsd: number|null, keyVar: string, journalFile: string }}
 */
export function selectNetwork(args) {
  const has = (n) => args.includes(`--${n}`);
  const capArg = args.find((a) => a.startsWith('--max-spend-usd='));
  const mainnet = has('mainnet');
  if (!mainnet) {
    if (has('confirm-mainnet')) throw new NetworkFlagError('--confirm-mainnet without --mainnet. Nothing was sent.');
    if (capArg) throw new NetworkFlagError('--max-spend-usd is for mainnet runs only. Nothing was sent.');
    return { net: BSC_TESTNET, chain: bscTestnet, mainnet: false, maxSpendUsd: null, keyVar: 'PRIVATE_KEY_TESTNET', journalFile: 'state/journal-bsc-testnet.jsonl' };
  }
  const missing = [];
  if (!has('confirm-mainnet')) missing.push('--confirm-mainnet');
  if (!capArg) missing.push('--max-spend-usd=<n>');
  if (missing.length) throw new NetworkFlagError(`mainnet needs ${missing.join(' and ')} as well. Nothing was sent.`);
  const raw = capArg.slice('--max-spend-usd='.length);
  const maxSpendUsd = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
  if (!(maxSpendUsd > 0) || maxSpendUsd > MAX_SPEND_USD_LIMIT) throw new NetworkFlagError(`--max-spend-usd must be a number above 0 and at most ${MAX_SPEND_USD_LIMIT} (got "${raw}"). Nothing was sent.`);
  return { net: BSC_MAINNET, chain: bsc, mainnet: true, maxSpendUsd, keyVar: 'PRIVATE_KEY_MAINNET', journalFile: 'state/journal-bsc-mainnet.jsonl' };
}

/**
 * Running total of what a run may still spend under its cap, in wei, at a fixed price.
 * Value and gas are both counted; gas at its worst case (gas bound x gas price).
 */
export class SpendCap {
  /** @param {number} maxSpendUsd @param {bigint} answer feed answer @param {number} decimals feed decimals */
  constructor(maxSpendUsd, answer, decimals) {
    if (answer <= 0n) throw new Error('price must be positive');
    this.maxSpendUsd = maxSpendUsd;
    this.answer = answer;
    this.decimals = decimals;
    // cap in wei = usd * 10^18 * 10^decimals / answer (exact integers, floor)
    this.capWei = (BigInt(Math.round(maxSpendUsd * 1e6)) * 10n ** BigInt(18 + decimals)) / (answer * 10n ** 6n);
    this.spentWei = 0n;
  }

  /** USD value of wei at this cap's price, for messages and reports (not for decisions). */
  usd(wei) {
    return Number((wei * this.answer) / 10n ** BigInt(this.decimals)) / 1e18;
  }

  /** Reserve wei before a send; throws, reserving nothing, if it would pass the cap. */
  reserve(wei, what) {
    if (this.spentWei + wei > this.capWei) {
      throw new Error(`spend cap: ${what} needs $${this.usd(wei).toFixed(4)}; already reserved $${this.usd(this.spentWei).toFixed(4)} of the $${this.maxSpendUsd} cap (--max-spend-usd). Nothing more is sent.`);
    }
    this.spentWei += wei;
  }

  summary() {
    return { maxSpendUsd: this.maxSpendUsd, capWei: this.capWei.toString(), reservedWei: this.spentWei.toString(), reservedUsd: Number(this.usd(this.spentWei).toFixed(6)) };
  }
}
