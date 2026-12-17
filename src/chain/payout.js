// Idempotent transaction sender.
//
//   prepare -> sign locally -> txHash = keccak256(raw) -> journal "signed" (raw included)
//   -> eth_sendRawTransaction (never aborted) -> on any doubt, look the hash up first
//   -> rebroadcast only the SAME raw bytes -> poll the receipt.
//
// The journal entry is written before the first broadcast, so a crash, a timeout or a breaker trip
// can never lead to a second, different transaction for the same payout: the next run finds the
// pending entry and drives that exact transaction to a result.
import { keccak256 } from 'viem';
import { RpcError, BreakerOpen } from './rpc.js';
import { utcDay } from '../agent/journal.js';

const hex = (n) => `0x${BigInt(n).toString(16)}`;
const big = (h) => BigInt(h);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** RPC errors that mean "this exact transaction is already in the pool". */
const ALREADY_KNOWN = /already known|known transaction|already imported|alreadyknown/i;
/** RPC errors that mean "this nonce is used": it may be ours (mined) or a conflicting transaction. */
const NONCE_USED = /nonce too low|nonce is too low|replacement transaction underpriced|already used/i;

export class PayoutError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'PayoutError';
  }
}

export class Sender {
  /**
   * @param {object} o
   * @param {{ call: Function, send: Function }} o.rpc see rpc.js createRpc
   * @param {import('../agent/journal.js').Journal} o.journal
   * @param {{ address: `0x${string}`, signTransaction: Function }} o.account viem local account
   * @param {number} o.chainId
   * @param {bigint} o.maxGasPriceWei
   * @param {string} o.explorer
   * @param {number} [o.pollMs] receipt poll interval
   * @param {number} [o.receiptTimeoutMs] how long to poll before leaving the tx pending for the next run
   * @param {number} [o.sendWaitMs] how long to wait for eth_sendRawTransaction's answer (not an abort)
   * @param {number} [o.rebroadcastAfterMs] while polling, re-send the same raw if the node forgot it
   * @param {number} [o.maxBroadcasts] broadcasts of one raw tx, in total
   * @param {(msg: string) => void} [o.log]
   */
  constructor(o) {
    Object.assign(this, { pollMs: 3_000, receiptTimeoutMs: 180_000, sendWaitMs: 90_000, rebroadcastAfterMs: 30_000, maxBroadcasts: 3, log: () => {} }, o);
    this.from = this.account.address;
  }

  txUrl(hash) {
    return `${this.explorer}/tx/${hash}`;
  }

  /**
   * Next nonce: the node's pending count, but never below what this agent has already used.
   * A load-balanced RPC can answer from a backend that has not seen the last block yet.
   */
  async nextNonce() {
    const node = Number(big(await this.rpc.call('eth_getTransactionCount', [this.from, 'pending'])));
    let used = -1;
    for (const t of this.journal.transactions().values()) {
      if (t.from === this.from && t.chainId === this.chainId && (t.status !== 'failed' || t.nonceConsumed)) used = Math.max(used, t.nonce);
    }
    return Math.max(node, used + 1);
  }

  async gasPrice() {
    const wei = big(await this.rpc.call('eth_gasPrice', []));
    if (wei > this.maxGasPriceWei) throw new PayoutError(`gas price ${wei} wei is above the policy cap ${this.maxGasPriceWei} wei`);
    return wei;
  }

  /** Fill nonce, gas and gas price. Estimates gas with a 20% margin (unused gas is not charged). */
  async prepare({ to, value = 0n, data = '0x' }) {
    const [nonce, gasPrice, est] = await Promise.all([this.nextNonce(), this.gasPrice(), this.estimateGas({ to, value, data })]);
    const gas = (big(est) * 12n) / 10n;
    return { to, value, data, nonce, gasPrice, gas };
  }

  /**
   * eth_estimateGas, retried on an RPC error: a load-balanced endpoint can answer from a backend
   * one block behind (e.g. one that has not seen the wrap yet). Nothing is signed before this.
   */
  async estimateGas({ to, value, data }, attempts = 3) {
    for (let i = 1; ; i++) {
      try {
        return await this.rpc.call('eth_estimateGas', [{ from: this.from, to, value: hex(value), data }]);
      } catch (e) {
        if (!(e instanceof RpcError) || i >= attempts) throw e;
        this.log(`estimateGas: ${e.rpcMessage}; retry ${i}/${attempts - 1}`);
        await sleep(this.pollMs);
      }
    }
  }

  /** Sign locally (legacy, EIP-155 chain id) and compute the hash before anything is sent. */
  async sign(p) {
    const raw = await this.account.signTransaction({ type: 'legacy', chainId: this.chainId, nonce: p.nonce, gas: p.gas, gasPrice: p.gasPrice, to: p.to, value: p.value, data: p.data });
    return { ...p, raw, txHash: keccak256(raw) };
  }

  /**
   * Write-ahead: journal the signed transaction. After this returns the transaction exists for
   * every future run, whether or not it ever reaches the network.
   * @param {Awaited<ReturnType<Sender['sign']>>} s
   * @param {Record<string, unknown>} meta kind ('payout'|'wrap'), payee, token, usd, price...
   */
  record(s, meta) {
    return this.journal.append({
      journal: 'tx',
      event: 'signed',
      txHash: s.txHash,
      raw: s.raw,
      chainId: this.chainId,
      from: this.from,
      to: s.to,
      value: s.value.toString(),
      data: s.data,
      nonce: s.nonce,
      gas: s.gas.toString(),
      gasPrice: s.gasPrice.toString(),
      day: utcDay(),
      explorerUrl: this.txUrl(s.txHash),
      ...meta,
    });
  }

  event(tx, event, fields = {}) {
    this.journal.append({ journal: 'tx', event, txHash: tx.txHash, ...fields });
  }

  /**
   * What does the chain know about this transaction?
   * @returns {Promise<'mined'|'pooled'|'nonce-consumed'|'unknown'>}
   */
  async lookup(tx) {
    const receipt = await this.rpc.call('eth_getTransactionReceipt', [tx.txHash]);
    if (receipt) return 'mined';
    const byHash = await this.rpc.call('eth_getTransactionByHash', [tx.txHash]);
    if (byHash) return byHash.blockNumber ? 'mined' : 'pooled';
    const latest = Number(big(await this.rpc.call('eth_getTransactionCount', [tx.from, 'latest'])));
    if (latest > tx.nonce) {
      // Nonce is used. Ours could have been mined between the two reads above: check once more.
      const again = await this.rpc.call('eth_getTransactionReceipt', [tx.txHash]);
      return again ? 'mined' : 'nonce-consumed';
    }
    return 'unknown';
  }

  /**
   * One broadcast of the journaled raw bytes. Never aborted; on no answer or an unclear answer,
   * the caller looks the hash up before doing anything else.
   * @returns {Promise<'accepted'|'unclear'|{ rejected: string }>}
   */
  async broadcast(tx, attempt) {
    this.log(`broadcast #${attempt} ${tx.txHash}`);
    try {
      const got = await this.rpc.send('eth_sendRawTransaction', [tx.raw], { waitMs: this.sendWaitMs });
      if (typeof got === 'string' && got.toLowerCase() !== tx.txHash.toLowerCase()) {
        throw new PayoutError(`node returned hash ${got}, precomputed ${tx.txHash}: refusing to continue`);
      }
      this.event(tx, 'broadcast', { attempt, answer: 'accepted' });
      return 'accepted';
    } catch (e) {
      if (e instanceof PayoutError || e instanceof BreakerOpen) throw e;
      if (e instanceof RpcError && ALREADY_KNOWN.test(e.rpcMessage)) {
        this.event(tx, 'broadcast', { attempt, answer: 'already-known' });
        return 'accepted';
      }
      this.event(tx, 'broadcast', { attempt, answer: 'unclear', error: `${e.name}: ${String(e.message).slice(0, 200)}` });
      if (e instanceof RpcError && !NONCE_USED.test(e.rpcMessage)) return { rejected: e.rpcMessage };
      return 'unclear';
    }
  }

  /**
   * Drive one journaled transaction to a result. `fresh` = just signed, never broadcast.
   * Returns { status: 'confirmed'|'failed'|'pending', ... }. 'pending' means it is still unresolved
   * after receiptTimeoutMs: the journal keeps it and the next run continues from here.
   */
  async drive(tx, { fresh = false } = {}) {
    let broadcasts = tx.broadcasts ?? 0;
    let state = fresh ? 'unknown' : await this.lookup(tx);
    this.log(`tx ${tx.txHash}: ${fresh ? 'new' : `recovered, chain says ${state}`}`);

    if (state === 'nonce-consumed') return this.fail(tx, 'nonce used by a different transaction; this one can never be mined', true);
    if (state === 'unknown') {
      let lastRejection = null;
      while (state === 'unknown' && broadcasts < this.maxBroadcasts) {
        broadcasts += 1;
        const r = await this.broadcast(tx, broadcasts);
        if (r === 'accepted') { state = 'pooled'; break; }
        state = await this.lookup(tx); // never rebroadcast before checking the hash and nonce
        if (typeof r === 'object' && state === 'unknown') { lastRejection = r.rejected; break; }
      }
      if (state === 'nonce-consumed') return this.fail(tx, 'nonce used by a different transaction; this one can never be mined', true);
      if (state === 'unknown') {
        if (lastRejection) return this.fail(tx, `rejected by the node: ${lastRejection}`, false);
        this.log(`tx ${tx.txHash}: no node has it after ${broadcasts} broadcasts; left pending for the next run`);
        return { status: 'pending', txHash: tx.txHash, broadcasts, url: this.txUrl(tx.txHash) };
      }
    }
    return this.waitReceipt(tx, broadcasts);
  }

  async waitReceipt(tx, broadcasts) {
    const started = Date.now();
    let lastSeen = Date.now();
    while (Date.now() - started < this.receiptTimeoutMs) {
      let receipt = null;
      try {
        receipt = await this.rpc.call('eth_getTransactionReceipt', [tx.txHash]);
      } catch (e) {
        if (e instanceof BreakerOpen) throw e;
        this.log(`receipt read failed (${e.message}); retrying`);
      }
      if (receipt) {
        const fields = { blockNumber: Number(big(receipt.blockNumber)), gasUsed: big(receipt.gasUsed).toString(), effectiveGasPrice: receipt.effectiveGasPrice ? big(receipt.effectiveGasPrice).toString() : null };
        if (receipt.status === '0x1') {
          this.event(tx, 'confirmed', fields);
          return { status: 'confirmed', txHash: tx.txHash, broadcasts, url: this.txUrl(tx.txHash), ...fields };
        }
        return this.fail(tx, `reverted in block ${fields.blockNumber}`, true, fields);
      }
      // The node may drop a pooled transaction. If nobody has it and its nonce is free, send the same bytes again.
      if (Date.now() - lastSeen > this.rebroadcastAfterMs) {
        lastSeen = Date.now();
        const state = await this.lookup(tx);
        if (state === 'nonce-consumed') return this.fail(tx, 'nonce used by a different transaction; this one can never be mined', true);
        if (state === 'unknown' && broadcasts < this.maxBroadcasts) {
          broadcasts += 1;
          const r = await this.broadcast(tx, broadcasts);
          if (typeof r === 'object') this.log(`rebroadcast rejected: ${r.rejected}`);
        }
      }
      await sleep(this.pollMs);
    }
    this.log(`tx ${tx.txHash}: no receipt within ${this.receiptTimeoutMs} ms; left pending for the next run`);
    return { status: 'pending', txHash: tx.txHash, broadcasts, url: this.txUrl(tx.txHash) };
  }

  fail(tx, reason, nonceConsumed, fields = {}) {
    this.event(tx, 'failed', { reason, nonceConsumed, ...fields });
    return { status: 'failed', txHash: tx.txHash, reason, nonceConsumed, url: this.txUrl(tx.txHash), ...fields };
  }

  /** Sign, journal, then drive. With dryRun the transaction is signed and hashed, never journaled or sent. */
  async submit(call, meta, { dryRun = false } = {}) {
    const signed = await this.sign(await this.prepare(call));
    if (dryRun) return { status: 'dry-run', txHash: signed.txHash, nonce: signed.nonce, gas: signed.gas.toString(), gasPrice: signed.gasPrice.toString(), rawBytes: (signed.raw.length - 2) / 2 };
    const entry = this.record(signed, meta);
    const tx = { ...entry, status: 'signed' };
    return this.drive(tx, { fresh: true });
  }

  /**
   * Startup recovery: every journaled transaction from this account on this chain that has no
   * result yet is driven again (same raw bytes only). Also re-checks today's node-rejected
   * transactions, in case one landed after all.
   */
  async recover() {
    const results = [];
    const today = utcDay();
    for (const t of this.journal.transactions().values()) {
      if (t.from !== this.from || t.chainId !== this.chainId) continue;
      const pending = t.status === 'signed' || t.status === 'broadcast';
      const rejectedToday = t.status === 'failed' && !t.nonceConsumed && t.day === today;
      if (!pending && !rejectedToday) continue;
      if (rejectedToday) {
        const state = await this.lookup(t);
        if (state !== 'mined' && state !== 'pooled') continue;
        this.event(t, 'found-after-failure', { state });
      }
      results.push({ kind: t.kind, payee: t.payee ?? null, ...(await this.drive(t, { fresh: false })) });
    }
    return results;
  }
}
