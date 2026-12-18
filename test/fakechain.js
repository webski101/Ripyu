// A minimal in-memory JSON-RPC chain, served through a fetch function, for payout tests.
import { keccak256 } from 'viem';

const hex = (n) => `0x${BigInt(n).toString(16)}`;

export class FakeChain {
  constructor(from) {
    this.from = from;
    this.latestNonce = 0; // confirmed nonce count for `from`
    this.pool = new Map(); // hash -> raw
    this.mined = new Map(); // hash -> receipt
    this.sends = []; // every raw received by eth_sendRawTransaction, in order
    this.sendBehaviour = []; // queue: 'ok' | 'hang-land' | 'drop' | 'already-known' | 'reject' | 'nonce-low'
    this.autoMine = true;
    this.revert = new Set();
    this.staleNonceReads = 0; // answer this many pending-nonce reads with 0 (a lagging backend)
    this.calls = [];
    this.estimateFailures = 0; // answer this many eth_estimateGas calls with an execution error
  }

  mine() {
    for (const [hash] of this.pool) {
      this.mined.set(hash, { transactionHash: hash, blockNumber: '0x10', gasUsed: '0x5208', effectiveGasPrice: '0x5f5e100', status: this.revert.has(hash) ? '0x0' : '0x1' });
      this.latestNonce += 1;
    }
    this.pool.clear();
  }

  handle(method, params) {
    this.calls.push(method);
    switch (method) {
      case 'eth_chainId': return `0x${(this.chainId ?? 97).toString(16)}`;
      case 'eth_gasPrice': return '0x5f5e100';
      case 'eth_estimateGas':
        if (this.estimateFailures > 0) { this.estimateFailures -= 1; return { error: { code: 3, message: 'execution reverted' } }; }
        return '0x5208';
      case 'eth_getTransactionCount': {
        if (params[1] === 'pending' && this.staleNonceReads > 0) { this.staleNonceReads -= 1; return '0x0'; }
        return hex(this.latestNonce + (params[1] === 'pending' ? this.pool.size : 0));
      }
      case 'eth_getTransactionByHash': {
        const h = params[0];
        if (this.pool.has(h)) return { hash: h, blockNumber: null };
        if (this.mined.has(h)) return { hash: h, blockNumber: '0x10' };
        return null;
      }
      case 'eth_getTransactionReceipt': {
        if (this.autoMine) this.mine();
        return this.mined.get(params[0]) ?? null;
      }
      case 'eth_sendRawTransaction': {
        const raw = params[0];
        const hash = keccak256(raw);
        this.sends.push(raw);
        const b = this.sendBehaviour.shift() ?? 'ok';
        if (b === 'drop') return { transport: true };
        if (b === 'reject') return { error: { code: -32000, message: 'insufficient funds for gas * price + value' } };
        if (b === 'nonce-low') return { error: { code: -32000, message: 'nonce too low' } };
        if (!this.mined.has(hash)) this.pool.set(hash, raw);
        if (b === 'already-known') return { error: { code: -32000, message: 'already known' } };
        if (b === 'hang-land') return { hang: true };
        return hash;
      }
      default: throw new Error(`fake chain: unsupported ${method}`);
    }
  }

  /** A fetch-compatible function serving this chain. */
  fetchFn() {
    return async (_url, init) => {
      const req = JSON.parse(init.body);
      const out = await this.handle(req.method, req.params);
      if (out && out.transport) throw new TypeError('fetch failed');
      if (out && out.hang) return new Promise(() => {});
      const body = out && out.error ? { jsonrpc: '2.0', id: req.id, error: out.error } : { jsonrpc: '2.0', id: req.id, result: out ?? null };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
  }
}
