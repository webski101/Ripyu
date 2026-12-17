// globalThis.WebSocket (undici). The Nym tunnel opens its gateway connection with it, so the
// declared gateway is a clearnet exception reserved to @nymproject/mix-tunnel (caller check).
import { captureStack } from '../guard.js';
import { normPort } from '../decide.js';

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  const Orig = globalThis.WebSocket;
  if (typeof Orig !== 'function') return;
  class WebSocket extends Orig {
    constructor(url, protocols) {
      let u;
      try {
        u = new URL(url);
      } catch {
        u = null;
      }
      const scheme = u ? u.protocol.slice(0, -1) : null;
      const port = u ? normPort(scheme, u.port) : null;
      if (u) guard.check({ scheme, host: u.hostname, port }, 'websocket', { url: u, stack: captureStack() });
      guard.covering.push({ layer: 'websocket', host: u ? u.hostname.toLowerCase() : null, port });
      try {
        super(url, protocols);
      } finally {
        guard.covering.pop();
      }
    }
  }
  Object.defineProperty(globalThis, 'WebSocket', { value: WebSocket, writable: true, configurable: true });
}
