// node:dns and node:dns/promises: lookup, lookupService, resolve*, reverse, and Resolver
// instances. Every lookup is checked, also inside an approved fetch, so the ledger shows the
// clearnet DNS queries. Lookups of IP literals and localhost make no network query and are not logged.
import dns from 'node:dns';
import { isIP } from 'node:net';
import { isLocalHost } from '../decide.js';

const RESOLVE = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse'];

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  /** returns null when allowed or not a network query, else the GuardError */
  const gate = (host) => {
    const h = String(host ?? '');
    if (h === '' || isLocalHost(h)) return null;
    if (isIP(h)) return null; // no query is made for an IP literal (reverse() is gated separately)
    try {
      guard.check({ scheme: 'dns', host: h, port: 53 }, 'dns');
      return null;
    } catch (e) {
      return e;
    }
  };
  const gateReverse = (ip) => {
    try {
      guard.check({ scheme: 'dns', host: String(ip), port: 53 }, 'dns');
      return null;
    } catch (e) {
      return e;
    }
  };

  const wrapCb = (obj, name, isReverse = false) => {
    const orig = obj[name];
    if (typeof orig !== 'function') return;
    obj[name] = function (host, ...rest) {
      const err = isReverse ? gateReverse(host) : gate(host);
      if (err) {
        const cb = rest.findLast((a) => typeof a === 'function');
        if (cb) {
          process.nextTick(cb, err);
          return undefined;
        }
        throw err;
      }
      return orig.call(this, host, ...rest);
    };
  };
  const wrapPromise = (obj, name, isReverse = false) => {
    const orig = obj[name];
    if (typeof orig !== 'function') return;
    obj[name] = function (host, ...rest) {
      const err = isReverse ? gateReverse(host) : gate(host);
      if (err) return Promise.reject(err);
      return orig.call(this, host, ...rest);
    };
  };

  wrapCb(dns, 'lookup');
  wrapCb(dns, 'lookupService', true);
  for (const n of RESOLVE) {
    wrapCb(dns, n, n === 'reverse');
    wrapCb(dns.Resolver.prototype, n, n === 'reverse');
  }
  wrapPromise(dns.promises, 'lookup');
  wrapPromise(dns.promises, 'lookupService', true);
  for (const n of RESOLVE) {
    wrapPromise(dns.promises, n, n === 'reverse');
    wrapPromise(dns.promises.Resolver.prototype, n, n === 'reverse');
  }
}
