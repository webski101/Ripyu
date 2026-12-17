// JSON-RPC over the guarded mixFetch, with a circuit breaker.
//
// Reads may time out (an aborted read is harmless). Transaction sends are never aborted: mixFetch
// cannot cancel a request already in the tunnel, so `send` only stops WAITING and the caller then
// looks the transaction up by its precomputed hash (see payout.js).

export class RpcError extends Error {
  constructor(err) {
    super(`JSON-RPC error ${err?.code}: ${err?.message}`);
    this.name = 'RpcError';
    this.rpcCode = err?.code;
    this.rpcMessage = String(err?.message ?? '');
  }
}
export class TransportError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'TransportError';
  }
}
export class SendWaitTimeout extends Error {
  constructor(ms) {
    super(`no answer to the send within ${ms} ms (the request was not aborted)`);
    this.name = 'SendWaitTimeout';
  }
}
export class BreakerOpen extends Error {
  constructor(reason) {
    super(`circuit breaker open: ${reason}`);
    this.name = 'BreakerOpen';
  }
}

/** Trips on N consecutive transport failures or on a price move above the limit. Stays open. */
export class CircuitBreaker {
  constructor({ maxConsecutiveFailures = 3, maxPriceMovePct = 5 } = {}) {
    this.maxConsecutiveFailures = maxConsecutiveFailures;
    this.maxPriceMovePct = maxPriceMovePct;
    this.consecutiveFailures = 0;
    this.openReason = null;
    this.lastPrice = null;
    this.events = [];
  }
  assertClosed() {
    if (this.openReason) throw new BreakerOpen(this.openReason);
  }
  trip(reason) {
    if (!this.openReason) {
      this.openReason = reason;
      this.events.push({ at: new Date().toISOString(), event: 'tripped', reason });
    }
  }
  success() {
    this.consecutiveFailures = 0;
  }
  failure(why) {
    this.consecutiveFailures += 1;
    this.events.push({ at: new Date().toISOString(), event: 'rpc-failure', consecutive: this.consecutiveFailures, why: String(why).slice(0, 200) });
    if (this.consecutiveFailures >= this.maxConsecutiveFailures) this.trip(`${this.consecutiveFailures} consecutive RPC failures (last: ${why})`);
  }
  /** Record a price read; trips if it moved more than the limit since the previous read. */
  price(usd) {
    if (this.lastPrice !== null) {
      const movePct = (Math.abs(usd - this.lastPrice) / this.lastPrice) * 100;
      if (movePct > this.maxPriceMovePct) this.trip(`price moved ${movePct.toFixed(2)}% between reads (${this.lastPrice} -> ${usd}), limit ${this.maxPriceMovePct}%`);
    }
    this.lastPrice = usd;
    this.assertClosed();
  }
}

/** Wrap a fetch function so every exchange is counted by the breaker. */
export function breakerFetch(fetchFn, breaker) {
  return async (input, init) => {
    breaker.assertClosed();
    let res;
    try {
      res = await fetchFn(input, init);
    } catch (e) {
      breaker.failure(e?.message ?? e);
      throw e;
    }
    if (res.ok) breaker.success();
    else breaker.failure(`HTTP ${res.status}`);
    return res;
  };
}

/**
 * @param {{ url: string, fetchFn: typeof fetch }} o fetchFn should be breakerFetch(mixFetch, breaker)
 */
export function createRpc({ url, fetchFn }) {
  let id = 0;
  /** Sends still in flight. They are never aborted; settle() lets the caller wait for them before exit. */
  const inflight = new Set();
  async function post(method, params, signal) {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
      redirect: 'error', // a redirect turns a JSON-RPC POST into a body-less GET: refuse it
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) throw new TransportError(`HTTP ${res.status} from ${method}`);
    const body = await res.json();
    if (body.error) throw new RpcError(body.error);
    return body.result;
  }
  return {
    url,
    /** Read: may be aborted after timeoutMs. */
    call: (method, params = [], { timeoutMs = 60_000 } = {}) => post(method, params, AbortSignal.timeout(timeoutMs)),
    /** Send: never aborted. Resolves with the result, or rejects with SendWaitTimeout after waitMs. */
    send: (method, params = [], { waitMs = 90_000 } = {}) => {
      let timer;
      const request = post(method, params, undefined);
      const tracked = request.catch(() => {}).finally(() => inflight.delete(tracked));
      inflight.add(tracked);
      return Promise.race([
        request,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new SendWaitTimeout(waitMs)), waitMs);
        }),
      ]).finally(() => clearTimeout(timer));
    },
    /** Wait (up to maxMs) for sends that are still in flight. Returns how many were still open. */
    settle: async (maxMs = 120_000) => {
      if (inflight.size === 0) return 0;
      let timer;
      await Promise.race([Promise.allSettled([...inflight]), new Promise((r) => { timer = setTimeout(r, maxMs); })]);
      clearTimeout(timer);
      return inflight.size;
    },
  };
}
