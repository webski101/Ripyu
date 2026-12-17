// net.Server#listen (also http/https servers). Inbound listening is allowed on loopback only, for
// the local dashboard. Listening on all interfaces (the default when no host is given) is denied.
import net from 'node:net';
import { DENY, isLocalHost } from '../decide.js';
import { GuardError } from '../guard.js';

/** @returns {{ host: string|null, port: number|null } | null} null for a pipe / unix socket / handle */
export function listenTarget(args) {
  const a0 = args[0];
  if (a0 && typeof a0 === 'object') {
    if (a0.path || a0.fd !== undefined || a0._handle || a0.handle) return null;
    return { host: a0.host ?? null, port: a0.port ?? 0 };
  }
  if (typeof a0 === 'string' && !/^\d+$/.test(a0)) return null; // pipe path
  return { host: typeof args[1] === 'string' ? args[1] : null, port: a0 == null || typeof a0 === 'function' ? 0 : Number(a0) };
}

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  const orig = net.Server.prototype.listen;
  net.Server.prototype.listen = function listen(...args) {
    const t = listenTarget(args);
    if (t && !(t.host && isLocalHost(t.host))) {
      const d = { scheme: 'tcp-listen', host: t.host ?? '(all interfaces)', port: t.port };
      const result = { decision: DENY, flowId: null, reason: 'inbound listening is allowed on loopback (127.0.0.1) only', identityLinked: false };
      guard.record('listen', d, result);
      if (guard.enforcing) throw new GuardError('listen', d, result);
    }
    return orig.apply(this, args);
  };
}
