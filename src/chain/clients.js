// viem clients whose every request goes through the guarded mixFetch.
import { createPublicClient, http } from 'viem';
import { bscTestnet } from 'viem/chains';
import { BSC_TESTNET } from '../config.js';
import { mixFetch } from '../mixnet/tunnel.js';

/** viem's default 10 s timeout is too short for the mixnet's first requests. */
export const MIXNET_TIMEOUT_MS = 60_000;

export function mixnetTransport(rpc = BSC_TESTNET.rpc) {
  return http(rpc, { fetchFn: mixFetch, timeout: MIXNET_TIMEOUT_MS });
}

export function testnetPublicClient() {
  if (bscTestnet.id !== BSC_TESTNET.chainId) throw new Error(`viem bscTestnet id ${bscTestnet.id} != ${BSC_TESTNET.chainId}`);
  return createPublicClient({ chain: bscTestnet, transport: mixnetTransport() });
}
