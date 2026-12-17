// Payout journal: an append-only, hash-chained record of every transaction the agent signs.
// Write-ahead: the signed raw transaction and its hash are journaled BEFORE the broadcast, so after a
// crash or timeout the agent can find it again and only ever rebroadcast those same bytes.
import fs from 'node:fs';
import { Ledger, readLedger } from '../guard/ledger.js';

/** Journal event -> transaction status. 'found-after-failure' puts a node-rejected tx back in play. */
const STATUS = { broadcast: 'broadcast', confirmed: 'confirmed', failed: 'failed', 'found-after-failure': 'broadcast' };

export const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);

export class Journal {
  /** @param {string} file */
  constructor(file) {
    this.ledger = new Ledger(file);
    this.file = this.ledger.file;
  }

  /** @param {Record<string, unknown>} fields */
  append(fields) {
    return this.ledger.append(fields);
  }

  entries() {
    return fs.existsSync(this.file) ? readLedger(this.file) : [];
  }

  /**
   * Current state of every signed transaction, keyed by hash: the signed entry merged with later events.
   * @returns {Map<string, { hash: string, status: 'signed'|'broadcast'|'confirmed'|'failed', [k: string]: unknown }>}
   */
  transactions() {
    const txs = new Map();
    for (const e of this.entries()) {
      if (!e.hash || e.journal !== 'tx') continue;
      const key = e.txHash;
      const prev = txs.get(key);
      if (e.event === 'signed') txs.set(key, { ...e, status: 'signed', signedAt: e.ts });
      else if (prev) txs.set(key, { ...prev, ...withoutChain(e), status: STATUS[e.event] ?? prev.status });
    }
    return txs;
  }

  pending() {
    return [...this.transactions().values()].filter((t) => t.status === 'signed' || t.status === 'broadcast');
  }

  /** Payouts (not wraps) that count against today's caps: pending or confirmed, signed today (UTC). */
  payoutsOn(day = utcDay()) {
    return [...this.transactions().values()].filter((t) => t.kind === 'payout' && t.day === day && t.status !== 'failed');
  }
}

function withoutChain(e) {
  const { seq, ts, prevHash, hash, pid, thread, ...rest } = e;
  return { ...rest, lastEventAt: ts };
}
