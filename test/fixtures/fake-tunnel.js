// Fake tunnel for agent integration tests: mixFetch serves an in-memory BSC testnet (or, with
// RIPYU_FAKE_NET=mainnet, an in-memory BSC mainnet at the mainnet addresses). No network.
import { encodeFunctionResult, decodeFunctionData, parseAbi, parseTransaction, encodeEventTopics, encodeAbiParameters, keccak256, getAddress, recoverTransactionAddress } from 'viem';
import { IDENTITY_ABI } from '../../src/chain/identity.js';
import { FakeChain } from '../fakechain.js';
import { AGGREGATOR_ABI } from '../../src/chain/price.js';
import { BSC_TESTNET, BSC_MAINNET } from '../../src/config.js';

const TOKEN_ABI = parseAbi(['function name() view returns (string)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)', 'function balanceOf(address) view returns (uint256)']);
const scenario = process.env.RIPYU_FAKE_SCENARIO ?? 'ok';
const NET = process.env.RIPYU_FAKE_NET === 'mainnet' ? BSC_MAINNET : BSC_TESTNET;
const chain = new FakeChain();
chain.chainId = NET.chainId;
let reads = 0;
let echoCalls = 0;
const base = chain.handle.bind(chain);
chain.handle = (method, params) => {
  if (method === 'eth_getBalance') return scenario === 'poor' ? '0x0' : `0x${(10n ** 18n).toString(16)}`;
  if (method === 'eth_getCode') return '0x6080';
  if (method === 'eth_call') {
    const { to, data } = params[0];
    if (to.toLowerCase() === NET.feeds.bnbUsd.address.toLowerCase()) {
      const { functionName } = decodeFunctionData({ abi: AGGREGATOR_ABI, data });
      if (functionName === 'description') return encodeFunctionResult({ abi: AGGREGATOR_ABI, functionName, result: 'BNB / USD' });
      if (functionName === 'decimals') return encodeFunctionResult({ abi: AGGREGATOR_ABI, functionName, result: 8 });
      reads += 1;
      const answer = scenario === 'price-jump' && reads > 2 ? 470_00000000n : 434_70455426n;
      const now = BigInt(Math.floor(Date.now() / 1000));
      return encodeFunctionResult({ abi: AGGREGATOR_ABI, functionName, result: [1n, answer, now - 10n, now - 10n, 1n] });
    }
    if (to.toLowerCase() === NET.tokens.WBNB.address.toLowerCase()) {
      const { functionName } = decodeFunctionData({ abi: TOKEN_ABI, data });
      const result = { name: 'Wrapped BNB', symbol: 'WBNB', decimals: 18, balanceOf: 0n }[functionName];
      return encodeFunctionResult({ abi: TOKEN_ABI, functionName, result });
    }
  }
  return base(method, params);
};

// ERC-8004 Identity Registry, in memory: agentIds start after the ~3300 already on testnet.
const REG = NET.identityRegistry.address.toLowerCase();
const identity = { next: 3318n, owners: new Map(), uris: new Map(), pendingRegister: new Map(), pendingUri: new Map() };
const before = chain.handle;
chain.handle = (method, params) => {
  if (method === 'eth_call' && params[0].to?.toLowerCase() === REG) {
    if (scenario === 'registry-impostor') return encodeFunctionResult({ abi: IDENTITY_ABI, functionName: 'name', result: 'NotIt' });
    const { functionName, args } = decodeFunctionData({ abi: IDENTITY_ABI, data: params[0].data });
    const r = (result) => encodeFunctionResult({ abi: IDENTITY_ABI, functionName, result });
    switch (functionName) {
      case 'name': return r('AgentIdentity');
      case 'symbol': return r('AGENT');
      case 'getVersion': return r('2.0.0');
      case 'supportsInterface': return r(args[0] === '0x80ac58cd');
      case 'eip712Domain': return r(['0x0f', 'ERC8004IdentityRegistry', '1', BigInt(NET.chainId), getAddress(REG), `0x${'0'.repeat(64)}`, []]);
      case 'register': return r(identity.next);
      case 'ownerOf': if (!identity.owners.has(args[0])) return { error: { code: 3, message: 'execution reverted' } }; return r(identity.owners.get(args[0]));
      case 'tokenURI': return r(identity.uris.get(args[0]) ?? '');
      case 'getAgentWallet': return r(identity.owners.get(args[0]) ?? getAddress(`0x${'0'.repeat(40)}`));
      default: throw new Error(`fake registry: ${functionName}`);
    }
  }
  if (method === 'eth_sendRawTransaction') {
    const tx = parseTransaction(params[0]);
    if (tx.to?.toLowerCase() === REG) {
      const hash = keccak256(params[0]);
      const { functionName, args } = decodeFunctionData({ abi: IDENTITY_ABI, data: tx.data });
      if (functionName === 'register') identity.pendingRegister.set(hash, params[0]);
      if (functionName === 'setAgentURI') identity.pendingUri.set(hash, args);
    }
  }
  const out = before(method, params);
  if (method === 'eth_getTransactionReceipt' && out) {
    const h = params[0];
    if (identity.pendingRegister.has(h)) {
      return (async () => {
        const owner = await recoverTransactionAddress({ serializedTransaction: identity.pendingRegister.get(h) });
        const id = identity.next;
        identity.next += 1n;
        identity.owners.set(id, owner);
        identity.pendingRegister.delete(h);
        identity.registeredReceipt = { ...out, logs: [{ address: getAddress(REG), topics: encodeEventTopics({ abi: IDENTITY_ABI, eventName: 'Registered', args: { agentId: id, owner } }), data: encodeAbiParameters([{ type: 'string' }], ['']) }] };
        identity.receipts ??= new Map();
        identity.receipts.set(h, identity.registeredReceipt);
        return identity.registeredReceipt;
      })();
    }
    if (identity.receipts?.has(h)) return identity.receipts.get(h);
    if (identity.pendingUri.has(h)) {
      const [id, uri] = identity.pendingUri.get(h);
      identity.uris.set(id, uri);
      identity.pendingUri.delete(h);
    }
  }
  return out;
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
  if (url.startsWith(NET.rpc)) return rpcFetch(url, init);
  throw new Error(`fake tunnel: no route for ${url}`);
}
export async function stopTunnelAndExit(code = 0) {
  process.exit(code);
}
