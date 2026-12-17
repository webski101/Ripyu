// node:dgram. Ripyu sends no UDP; a UDP socket is how a raw DNS query to port 53 would leak.
import dgram from 'node:dgram';

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  const orig = dgram.createSocket;
  dgram.createSocket = function createSocket(...args) {
    const type = typeof args[0] === 'string' ? args[0] : args[0]?.type;
    guard.check({ scheme: 'udp', host: type ?? null, port: null }, 'dgram');
    return orig.apply(this, args);
  };
}
