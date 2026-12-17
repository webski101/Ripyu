// node:http, node:https (request, get) and node:http2 (connect). Ripyu itself never uses them,
// so only declared clearnet exceptions pass; mixnet-declared hosts reached here are a bypass.
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import { normPort } from '../decide.js';

function dest(defaultProtocol, args) {
  let url = null;
  let opts = {};
  if (typeof args[0] === 'string' || args[0] instanceof URL) {
    url = new URL(args[0]);
    if (args[1] && typeof args[1] === 'object' && typeof args[1] !== 'function') opts = args[1];
  } else if (args[0] && typeof args[0] === 'object') {
    opts = args[0];
  }
  const scheme = String(opts.protocol ?? url?.protocol ?? defaultProtocol).replace(/:$/, '');
  const host = opts.hostname ?? (opts.host ? String(opts.host).replace(/:\d+$/, '') : undefined) ?? url?.hostname ?? 'localhost';
  const port = normPort(scheme, opts.port ?? (url?.port || undefined));
  let full = url;
  try {
    full ??= new URL(`${scheme}://${host}${opts.path ?? '/'}`);
  } catch {
    full = null;
  }
  return { d: { scheme, host, port }, url: full, headers: opts.headers };
}

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  for (const [mod, proto, layer] of [[http, 'http:', 'http'], [https, 'https:', 'https']]) {
    for (const name of ['request', 'get']) {
      const orig = mod[name];
      mod[name] = function (...args) {
        const { d, url, headers } = dest(proto, args);
        guard.check(d, layer, { url, headers });
        return guard.passthrough(() => orig.apply(this, args), { layer, host: d.host, port: d.port });
      };
    }
  }
  const origConnect = http2.connect;
  http2.connect = function (authority, ...rest) {
    const u = new URL(authority);
    const scheme = u.protocol.slice(0, -1);
    const port = normPort(scheme, u.port);
    guard.check({ scheme, host: u.hostname, port }, 'http2', { url: u });
    return guard.passthrough(() => origConnect.call(this, authority, ...rest), { layer: 'http2', host: u.hostname, port });
  };
}
