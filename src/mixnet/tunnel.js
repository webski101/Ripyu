// The Nym tunnel: setup with a deadline, the guarded mixFetch that all app traffic uses, teardown.
import { performance } from 'node:perf_hooks';
import { setupMixTunnel, mixFetch as rawMixFetch, disconnectMixTunnel, getTunnelState } from '@nymproject/mix-fetch';
import { NYM } from '../config.js';
import { currentGuard, captureStack } from '../guard/guard.js';
import { normPort } from '../guard/decide.js';
import { GENERIC_UA } from '../guard/discipline.js';

let setupPromise;
/** @type {{ setupMs: number, startedAt: string, opts: object } | null} */
export let tunnelInfo = null;

export function tunnelOptions() {
  return {
    preferredGateway: NYM.preferredGateway || undefined,
    disableCoverTraffic: NYM.disableCoverTraffic,
    disablePoissonTraffic: NYM.disablePoissonTraffic,
  };
}

/**
 * Bring the tunnel up once per process. setupMixTunnel() may stay pending forever when the gateway
 * connection fails (seen with mix-fetch 3.1.2), so this applies its own deadline and keeps the
 * event loop alive meanwhile. A second setupMixTunnel() call rejects, so the promise is memoised.
 */
export function startTunnel({ deadlineMs = NYM.setupDeadlineMs, debug = false } = {}) {
  setupPromise ??= (async () => {
    const opts = tunnelOptions();
    if (opts.disableCoverTraffic || opts.disablePoissonTraffic) throw new Error('cover traffic and Poisson sending must stay on');
    const startedAt = new Date().toISOString();
    const t0 = performance.now();
    const keepAlive = setInterval(() => {}, 10_000);
    let timer;
    try {
      await Promise.race([
        setupMixTunnel({ ...opts, debug }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`setupMixTunnel() did not settle within ${deadlineMs} ms`)), deadlineMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      clearInterval(keepAlive);
    }
    const state = await getTunnelState();
    if (state.state !== 'ready') throw new Error(`tunnel state after setup: ${JSON.stringify(state)}`);
    tunnelInfo = { setupMs: Number((performance.now() - t0).toFixed(1)), startedAt, opts };
    return tunnelInfo;
  })();
  return setupPromise;
}

export { getTunnelState };

/** Disconnect, then exit: wasm timers keep a Node process alive after disconnect. */
export async function stopTunnelAndExit(code = 0) {
  try {
    if (setupPromise) await disconnectMixTunnel();
  } catch (e) {
    console.error('disconnectMixTunnel failed:', e?.message ?? e);
  }
  process.exit(code);
}

function urlOf(input) {
  if (typeof input === 'string') return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

/**
 * The only way Ripyu's own traffic leaves the machine. The guard checks the destination at the
 * `mixfetch` layer (declared mixnet flow, TLS, no identity tokens) and the request goes out with
 * one fixed generic User-Agent; redirects are refused (see below). Like mixFetch, an abort rejects the promise but does not cancel a
 * request already in the tunnel: never pass a signal to a transaction send.
 * @param {string|URL|Request} input
 * @param {RequestInit} [init]
 */
export async function mixFetch(input, init = {}) {
  const url = urlOf(input);
  const headers = new Headers(init.headers ?? (typeof Request === 'function' && input instanceof Request ? input.headers : undefined));
  const guard = currentGuard();
  if (guard) {
    const scheme = url.protocol.slice(0, -1);
    guard.check({ scheme, host: url.hostname, port: normPort(scheme, url.port) }, 'mixfetch', { url, headers, stack: captureStack() });
  }
  headers.set('user-agent', GENERIC_UA);
  // mix-fetch follows redirects INSIDE the tunnel, where the guard cannot see the new destination,
  // so a redirect could reach an undeclared host. Refuse them; 'manual' hands the 3xx to the caller.
  const redirect = init.redirect === 'manual' ? 'manual' : 'error';
  return rawMixFetch(input, { ...init, headers, redirect });
}
