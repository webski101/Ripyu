// (destination, layer, request) -> MIXNET | CLEARNET_EXCEPTION | DENY
//
// Pure: no I/O, no clock. The guard calls it for every egress attempt and writes the result to
// the ledger before acting on it.
//
// Layers, from the top of the stack down:
//   mixfetch   Ripyu's wrapper around mixFetch: the only way app traffic leaves (route "mixnet")
//   fetch      global fetch (undici)          websocket  global WebSocket
//   http/https http(s).request/get            http2      http2.connect
//   tls        tls.connect                    net        net.Socket#connect (all TCP)
//   dns        dns.lookup / resolve*          dgram      UDP sockets
//   child_process, socket-observed (diagnostics channel: a socket that skipped the guard)
import { destKey } from './compile.js';
import { identityTokens, plaintextReason } from './discipline.js';

export const MIXNET = 'MIXNET';
export const CLEARNET_EXCEPTION = 'CLEARNET_EXCEPTION';
export const DENY = 'DENY';

const DEFAULT_PORT = { https: 443, wss: 443, http: 80, ws: 80 };
const CALLER_CHECKED_LAYERS = new Set(['fetch', 'websocket']);

/**
 * Normalise a host: lowercase, no trailing dot, no IPv6 brackets.
 * @param {string} host
 */
export function normHost(host) {
  let h = String(host ?? '').toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/** @param {string} scheme @param {string|number|undefined|null} port */
export function normPort(scheme, port) {
  if (port === undefined || port === null || port === '') return DEFAULT_PORT[scheme] ?? null;
  const n = Number(port);
  return Number.isInteger(n) ? n : null;
}

/** Hosts that never leave the machine. Lookups of them make no network query. */
export function isLocalHost(host) {
  const h = normHost(host);
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.startsWith('127.');
}

const callerOk = (flow, stack) => {
  const need = flow.match.caller;
  if (!need) return true;
  return String(stack ?? '').replaceAll('\\', '/').includes(`/node_modules/${need}/`);
};

/**
 * @param {ReturnType<import('./compile.js').compileManifest>} compiled
 * @param {string} profile
 * @param {{ scheme: string, host: string, port: number|null }} dest
 * @param {string} layer
 * @param {{ url?: URL|null, headers?: unknown, stack?: string }} [req]
 * @returns {{ decision: string, flowId: string|null, reason: string, identityLinked: boolean, reroute?: boolean }}
 */
export function decide(compiled, profile, dest, layer, req = {}) {
  const deny = (reason, flowId = null) => ({ decision: DENY, flowId, reason, identityLinked: false });
  const table = compiled.table[profile];
  if (!table) return deny(`unknown profile "${profile}"`);

  if (layer === 'dgram') return deny('UDP is not used by Ripyu; raw UDP (e.g. DNS to port 53) would bypass the mixnet');
  if (layer === 'child_process') return deny('child processes run outside the guard (e.g. curl); Ripyu starts none');

  const scheme = dest.scheme;
  const host = normHost(dest.host);
  const port = dest.port;
  const plain = plaintextReason(scheme);
  if (plain) return deny(plain);

  // Which declared scheme(s) a destination at this layer can belong to.
  let candidates;
  switch (layer) {
    case 'mixfetch':
    case 'fetch':
    case 'http':
    case 'https':
    case 'http2':
      candidates = ['https'];
      break;
    case 'websocket':
      candidates = ['wss'];
      break;
    case 'tls':
    case 'net':
    case 'socket-observed':
      candidates = ['https', 'wss'];
      break;
    case 'dns':
      candidates = ['dns'];
      break;
    default:
      return deny(`unknown layer "${layer}"`);
  }
  if (layer !== 'tls' && layer !== 'net' && layer !== 'socket-observed' && layer !== 'dns' && !candidates.includes(scheme)) {
    return deny(`scheme "${scheme}" is not allowed at layer ${layer}`);
  }

  const flows = candidates.flatMap((s) => table[destKey(s, host, s === 'dns' ? 53 : port)] ?? []);
  const mixnetFlow = flows.find((f) => f.route === 'mixnet');
  const clearFlow = flows.find((f) => f.route === 'clearnet-exception');

  const withDiscipline = (flow, decision, reason, extra = {}) => {
    const tokens = identityTokens(req.url ?? null, req.headers);
    if (tokens.length && !flow.identityLinked) {
      return deny(`identity token (${tokens.join(', ')}) on flow "${flow.id}", which is not declared identityLinked`, flow.id);
    }
    return { decision, flowId: flow.id, reason, identityLinked: flow.identityLinked, ...extra };
  };

  if (layer === 'mixfetch') {
    if (mixnetFlow) return withDiscipline(mixnetFlow, MIXNET, 'declared mixnet flow');
    if (clearFlow) return deny(`${host}:${port} is declared clearnet-exception "${clearFlow.id}", not mixnet`, clearFlow.id);
    return deny(`undeclared destination ${destKey(scheme, host, port)}`);
  }

  if (clearFlow) {
    if (CALLER_CHECKED_LAYERS.has(layer) && !callerOk(clearFlow, req.stack)) {
      return deny(`clearnet-exception "${clearFlow.id}" is reserved for ${clearFlow.match.caller}; this call came from elsewhere`, clearFlow.id);
    }
    return withDiscipline(clearFlow, CLEARNET_EXCEPTION, `declared clearnet exception (${layer})`);
  }

  if (mixnetFlow) {
    if (layer === 'fetch') return withDiscipline(mixnetFlow, MIXNET, 'declared mixnet flow called through global fetch: rerouted through mixFetch', { reroute: true });
    return deny(`${host}:${port} is declared mixnet ("${mixnetFlow.id}") but was reached at layer ${layer}, outside mixFetch: bypass`, mixnetFlow.id);
  }

  return deny(`undeclared destination ${layer === 'dns' ? `dns lookup of ${host}` : destKey(scheme, host, port)}`);
}
