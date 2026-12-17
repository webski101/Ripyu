// Chainlink BNB/USD via eth_call (over the mixnet, through the client's transport).
import { parseAbi } from 'viem';

export const AGGREGATOR_ABI = parseAbi([
  'function description() view returns (string)',
  'function decimals() view returns (uint8)',
  'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
]);

/**
 * Check the feed is the one we think it is. Run once per process before trusting any price.
 * @param {import('viem').PublicClient} client
 * @param {{ address: `0x${string}`, description: string, decimals: number }} feed
 */
export async function verifyFeed(client, feed) {
  const [description, decimals] = await Promise.all([
    client.readContract({ address: feed.address, abi: AGGREGATOR_ABI, functionName: 'description' }),
    client.readContract({ address: feed.address, abi: AGGREGATOR_ABI, functionName: 'decimals' }),
  ]);
  if (description !== feed.description) throw new Error(`feed ${feed.address} description "${description}", expected "${feed.description}"`);
  if (decimals !== feed.decimals) throw new Error(`feed ${feed.address} decimals ${decimals}, expected ${feed.decimals}`);
  return { description, decimals };
}

/**
 * @param {import('viem').PublicClient} client
 * @param {{ address: `0x${string}`, decimals: number, heartbeatSec: number }} feed
 * @param {number} [nowSec]
 */
export async function readBnbUsd(client, feed, nowSec = Math.floor(Date.now() / 1000)) {
  const [roundId, answer, , updatedAt] = await client.readContract({ address: feed.address, abi: AGGREGATOR_ABI, functionName: 'latestRoundData' });
  if (answer <= 0n) throw new Error(`feed answer ${answer} is not positive`);
  const ageSec = nowSec - Number(updatedAt);
  if (ageSec > feed.heartbeatSec) throw new Error(`price is stale: updated ${ageSec} s ago, heartbeat ${feed.heartbeatSec} s`);
  return { roundId, answer, decimals: feed.decimals, usd: Number(answer) / 10 ** feed.decimals, updatedAt: Number(updatedAt), ageSec };
}
