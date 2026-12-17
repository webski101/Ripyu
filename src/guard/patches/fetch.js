// globalThis.fetch (undici). Declared mixnet destinations are rerouted through mixFetch when
// enforcing; clearnet exceptions pass; everything else is denied.
import { captureStack } from '../guard.js';
import { normPort } from '../decide.js';

const NO_NETWORK = new Set(['data:', 'blob:']);

/** @param {unknown} input */
function toURL(input) {
  if (typeof input === 'string') return new URL(input);
  if (input instanceof URL) return input;
  if (input && typeof input === 'object' && 'url' in input) return new URL(input.url);
  return new URL(String(input));
}

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  const origFetch = globalThis.fetch;
  if (typeof origFetch !== 'function') return;
  globalThis.fetch = async function fetch(input, init) {
    let url;
    try {
      url = toURL(input);
    } catch {
      return origFetch.call(this, input, init); // invalid URL: fetch itself rejects it, no network
    }
    if (NO_NETWORK.has(url.protocol)) return origFetch.call(this, input, init);
    const scheme = url.protocol.slice(0, -1);
    const headers = init?.headers ?? (typeof Request === 'function' && input instanceof Request ? input.headers : undefined);
    const r = guard.check({ scheme, host: url.hostname, port: normPort(scheme, url.port) }, 'fetch', { url, headers, stack: captureStack() });
    if (r.reroute && guard.enforcing) {
      const { mixFetch } = await import('../../mixnet/tunnel.js');
      return mixFetch(input, init);
    }
    return guard.passthrough(() => origFetch.call(this, input, init), { layer: 'fetch', host: url.hostname, port: normPort(scheme, url.port) });
  };
}
