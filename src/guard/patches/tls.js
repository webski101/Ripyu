// node:tls. tls.connect opens its TCP socket via Socket#connect, so the net layer would see it
// too; it skips only when this tls.connect (same host and port) already decided it.
import tls from 'node:tls';

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  const orig = tls.connect;
  tls.connect = function connect(...args) {
    let opts = {};
    let port;
    let host;
    if (args[0] && typeof args[0] === 'object') opts = args[0];
    else {
      port = args[0];
      if (typeof args[1] === 'string') host = args[1];
      const o = args.find((a, i) => i > 0 && a && typeof a === 'object');
      if (o) opts = o;
    }
    const h = opts.host ?? host ?? 'localhost';
    const p = Number(opts.port ?? port);
    if (!opts.socket && !guard.coveredBy(['fetch', 'websocket', 'https', 'http2'], h, p)) {
      guard.check({ scheme: 'tls', host: opts.servername ?? h, port: p }, 'tls');
    }
    return guard.passthrough(() => orig.apply(this, args), { layer: 'tls', host: h, port: p });
  };
}
