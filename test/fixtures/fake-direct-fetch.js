// Test-only preload, loaded BEFORE the guard: replaces the real global fetch with a fake "direct
// internet", so the guard wraps (and checks) it exactly as it wraps the real one. No network.
// RIPYU_FAKE_DIRECT_IP sets the IP the fake echo services report (default 198.51.100.23).
const ip = process.env.RIPYU_FAKE_DIRECT_IP || '198.51.100.23';
globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.ipify.org')) return new Response(JSON.stringify({ ip }));
  if (url.startsWith('https://checkip.amazonaws.com')) return new Response(`${ip}\n`);
  if (url.startsWith('https://bsc-testnet-dataseed.bnbchain.org')) {
    const { id } = JSON.parse(init.body);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: '0x1' }));
  }
  throw new TypeError(`fake direct fetch: no route for ${url}`);
};
