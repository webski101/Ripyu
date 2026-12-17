// node:net. Socket.prototype.connect is the single choke point for every TCP connection made
// from JavaScript (net.connect, tls.connect, undici fetch and WebSocket, http agents).
import net from 'node:net';

/** Normalise Socket#connect arguments to { host, port } or { path }. */
export function connectTarget(args) {
  let a0 = args[0];
  if (Array.isArray(a0)) a0 = a0[0]; // net.connect() passes Node's internally normalised [options, cb]
  if (a0 && typeof a0 === 'object') {
    if (a0.path) return { path: a0.path };
    return { host: a0.host ?? 'localhost', port: Number(a0.port) };
  }
  if (typeof a0 === 'string' && !/^\d+$/.test(a0)) return { path: a0 };
  return { host: typeof args[1] === 'string' ? args[1] : 'localhost', port: Number(a0) };
}

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  const origProto = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const t = connectTarget(args);
    if (t.path === undefined && !guard.coveredBy(['tls', 'fetch', 'websocket', 'http', 'https', 'http2'], t.host, t.port)) {
      guard.check({ scheme: 'tcp', host: t.host, port: t.port }, 'net');
    }
    guard.approvedSockets.add(this);
    return guard.passthrough(() => origProto.apply(this, args), { layer: 'net', host: t.host ?? null, port: t.port ?? null });
  };
  const origConnect = net.connect;
  const wrapped = function connect(...args) {
    return origConnect.apply(this, args); // reaches the Socket#connect patch above
  };
  net.connect = wrapped;
  net.createConnection = wrapped;
}
