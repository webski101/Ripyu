// The guard: one per thread. Every patched egress path calls guard.check() before it acts.
//
// Modes (RIPYU_GUARD or --ripyu-guard=):
//   enforce (default)  DENY throws GuardError; declared mixnet traffic sent with global fetch is
//                      rerouted through mixFetch.
//   observe            every attempt is decided and logged, nothing is blocked or rerouted.
//   off                no patches at all (used for the control run that shows leaks).
import { decide, DENY, normHost } from './decide.js';

export const GUARD_KEY = Symbol.for('ripyu.guard');
export const MODES = Object.freeze(['enforce', 'observe', 'off']);

export class GuardError extends Error {
  constructor(layer, dest, result) {
    const where = dest.port ? `${dest.scheme}://${dest.host}:${dest.port}` : `${dest.scheme}:${dest.host ?? ''}`;
    super(`Ripyu guard: DENY ${layer} ${where}${result.flowId ? ` (flow "${result.flowId}")` : ''}: ${result.reason}. Fix: ${fixFor(result.reason)}`);
    this.name = 'GuardError';
    this.code = 'ERIPYU_DENIED';
    this.layer = layer;
    this.flowId = result.flowId;
  }
}

function fixFor(reason) {
  if (reason.startsWith('undeclared')) return 'declare the destination in ripyu.flows.json with route "mixnet" and send it with mixFetch (src/mixnet/tunnel.js), or remove the call';
  if (reason.includes('plaintext')) return 'use https:// or wss://';
  if (reason.startsWith('identity token')) return 'remove the credential, or declare the flow identityLinked: true with a justification';
  if (reason.includes('reserved for')) return 'only the named package may use this clearnet exception; app code must use mixFetch';
  if (reason.includes('child processes')) return 'do the work in-process; child processes cannot be guarded';
  if (reason.includes('UDP')) return 'Ripyu needs no UDP; DNS is resolved inside the tunnel';
  if (reason.includes('inbound listening')) return "listen on '127.0.0.1' explicitly";
  if (reason.includes('bypass')) return 'send this request with mixFetch from src/mixnet/tunnel.js';
  return 'see docs/THREAT_MODEL.md';
}

/** Capture a deep stack without changing the global limit for long. */
export function captureStack() {
  const prev = Error.stackTraceLimit;
  Error.stackTraceLimit = 60;
  const s = new Error().stack;
  Error.stackTraceLimit = prev;
  return s;
}

export class Guard {
  /**
   * @param {{ mode: string, profile: string, compiled: object, ledger: import('./ledger.js').Ledger, manifestPath: string, registerUrl: string }} o
   */
  constructor(o) {
    Object.assign(this, o);
    /**
     * Decisions in progress on this thread's synchronous call stack. A lower layer skips its own
     * check only when a higher layer already decided the SAME host and port (e.g. the TCP socket
     * under a tls.connect). Anything else opened in that window is still checked.
     * @type {{ layer: string, host: string|null, port: number|null }[]}
     */
    this.covering = [];
    /** Sockets that went through the guard's net patch (checked by the diagnostics observer). */
    this.approvedSockets = new WeakSet();
    this.counts = { MIXNET: 0, CLEARNET_EXCEPTION: 0, DENY: 0 };
  }

  get enforcing() {
    return this.mode === 'enforce';
  }

  /**
   * Decide, log, and throw on DENY when enforcing.
   * @param {{ scheme: string, host: string|null, port: number|null }} dest
   * @param {string} layer
   * @param {{ url?: URL|null, headers?: unknown, stack?: string }} [req]
   */
  check(dest, layer, req) {
    const d = { scheme: dest.scheme, host: dest.host == null ? null : normHost(dest.host), port: dest.port ?? null };
    const result = decide(this.compiled, this.profile, { ...d, host: d.host ?? '' }, layer, req);
    this.record(layer, d, result);
    if (this.enforcing && result.decision === DENY) throw new GuardError(layer, d, result);
    return result;
  }

  /** Write a decision to the ledger (also used for after-the-fact detections). */
  record(layer, d, result) {
    this.counts[result.decision] += 1;
    this.ledger.append({
      layer,
      scheme: d.scheme,
      host: d.host,
      port: d.port,
      flowId: result.flowId,
      decision: result.decision,
      reason: result.reason,
      identityLinked: result.identityLinked,
      enforced: this.enforcing,
      mode: this.mode,
      profile: this.profile,
    });
  }

  /**
   * Run fn while `cover` (an already-decided call) is on the stack.
   * @param {() => any} fn
   * @param {{ layer: string, host: string|null, port: number|null }} cover
   */
  passthrough(fn, cover) {
    this.covering.push({ layer: cover.layer, host: cover.host == null ? null : normHost(cover.host), port: cover.port ?? null });
    try {
      return fn();
    } finally {
      this.covering.pop();
    }
  }

  /**
   * Was this exact destination already decided by one of `layers` higher up the current call?
   * host === undefined matches any host (used for child_process: exec runs execFile internally).
   */
  coveredBy(layers, host, port) {
    const h = host == null ? host : normHost(host);
    return this.covering.some((c) => layers.includes(c.layer) && (h === undefined || (c.host === h && c.port === (port ?? null))));
  }
}

/** @returns {Guard|undefined} */
export const currentGuard = () => globalThis[GUARD_KEY];
