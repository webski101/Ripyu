// Fake tunnel for agent integration tests: mixFetch serves an in-memory BSC testnet, no network.
import { encodeFunctionResult, decodeFunctionData, parseAbi } from 'viem';
import { FakeChain } from '../fakechain.js';
import { AGGREGATOR_ABI } from '../../src/chain/price.js';
import { BSC_TESTNET } from '../../src/config.js';

const TOKEN_ABI = parseAbi(['function name() view returns (string)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)', 'function balanceOf(address) view returns (uint256)']);
const scenario = process.env.RIPYU_FAKE_SCENARIO ?? 'ok';
const chain = new FakeChain();
let reads = 0;
let echoCalls = 0;
const base = chain.handle.bind(chain);
chain.handle = (method, params) => {
  if (method === 'eth_getBalance') return scenario === 'poor' ? '0x0' : `0x${(10n ** 18n).toString(16)}`;
  if (method === 'eth_getCode') return '0x6080';
  if (method === 'eth_call') {
    const { to, data } = params[0];
    if (to.toLowerCase() === BSC_TESTNET.feeds.bnbUsd.address.toLowerCase()) {
      const { functionName } = decodeFunctionData({ abi: AGGREGATOR_ABI, data });
      if (functionName === 'description') return encodeFunctionResult({ abi: AGGREGATOR_ABI, functionName, result: 'BNB / USD' });
      if (functionName === 'decimals') return encodeFunctionResult({ abi: AGGREGATOR_ABI, functionName, result: 8 });
      reads += 1;
      const answer = scenario === 'price-jump' && reads > 2 ? 470_00000000n : 434_70455426n;
      const now = BigInt(Math.floor(Date.now() / 1000));
      return encodeFunctionResult({ abi: AGGREGATOR_ABI, functionName, result: [1n, answer, now - 10n, now - 10n, 1n] });
    }
    if (to.toLowerCase() === BSC_TESTNET.tokens.WBNB.address.toLowerCase()) {
      const { functionName } = decodeFunctionData({ abi: TOKEN_ABI, data });
      const result = { name: 'Wrapped BNB', symbol: 'WBNB', decimals: 18, balanceOf: 0n }[functionName];
      return encodeFunctionResult({ abi: TOKEN_ABI, functionName, result });
    }
  }
  return base(method, params);
};
const rpcFetch = chain.fetchFn();

export let tunnelInfo = null;
export const tunnelOptions = () => ({ disableCoverTraffic: false, disablePoissonTraffic: false });
export const getTunnelState = async () => ({ state: 'ready' });
export async function startTunnel() {
  tunnelInfo = { setupMs: 1, startedAt: new Date().toISOString(), opts: tunnelOptions(), fake: true };
  return tunnelInfo;
}
export async function mixFetch(input, init = {}) {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://api.ipify.org')) {
    echoCalls += 1;
    if (scenario === 'echo-timeout-once' && echoCalls === 1) throw new Error('operation timed out');
    if (scenario === 'echo-timeout') throw new Error('operation timed out');
    return new Response(JSON.stringify({ ip: '203.0.113.7' }));
  }
  if (url.startsWith('https://checkip.amazonaws.com')) return new Response('203.0.113.7\n');
  if (url.startsWith(BSC_TESTNET.rpc)) return rpcFetch(url, init);
  throw new Error(`fake tunnel: no route for ${url}`);
}
export async function stopTunnelAndExit(code = 0) {
  process.exit(code);
}
