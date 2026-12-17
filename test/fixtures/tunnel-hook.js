// Test-only loader hook: every import of src/mixnet/tunnel.js gets the fake tunnel instead.
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
  const fake = ${JSON.stringify(new URL('./fake-tunnel.js', import.meta.url).href)};
  export async function resolve(spec, ctx, next) {
    if (spec.endsWith('/mixnet/tunnel.js')) return { url: fake, shortCircuit: true };
    return next(spec, ctx);
  }
`));
