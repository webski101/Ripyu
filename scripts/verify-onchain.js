// Independent check of Ripyu's BSC mainnet evidence, read straight from the chain.
// No keys, no guard, no mixnet: anyone can run it and compare with report/payouts-mainnet.json
// and report/identity-mainnet.json. Prints only what the chain returns.
//
//   npm run verify:onchain
import { readFileSync } from 'node:fs';
import { createPublicClient, http, parseAbi } from 'viem';
import { bsc } from 'viem/chains';
import { BSC_MAINNET } from '../src/config.js';

const payouts = JSON.parse(readFileSync(new URL('../report/payouts-mainnet.json', import.meta.url), 'utf8'));
const identity = JSON.parse(readFileSync(new URL('../report/identity-mainnet.json', import.meta.url), 'utf8'));
const client = createPublicClient({ chain: bsc, transport: http(BSC_MAINNET.rpc) });
const registryAbi = parseAbi(['function ownerOf(uint256) view returns (address)', 'function getAgentWallet(uint256) view returns (address)']);

/** @type {[string, string][]} */
const txs = [];
for (const p of payouts.payouts ?? []) if (p.txHash) txs.push([`${p.token} payout`, p.txHash]);
for (const w of payouts.wraps ?? []) txs.push(['wrap BNB', w.txHash]);
const KIND = { 'identity-register': 'register', 'identity-uri': 'setAgentURI' };
for (const t of identity.txs ?? []) txs.push([KIND[t.kind] ?? t.kind, t.txHash]);

console.log(`chain id ${await client.getChainId()}  (${BSC_MAINNET.rpc}, read ${new Date().toISOString()})`);
const receipts = await Promise.all(txs.map(([label, hash]) => client.getTransactionReceipt({ hash }).then((r) => ({ label, hash, r }))));
receipts.sort((a, b) => (a.r.blockNumber < b.r.blockNumber ? -1 : 1));
let failed = 0;
for (const { label, hash, r } of receipts) {
  if (r.status !== 'success') failed++;
  console.log(`${label.padEnd(12)} ${hash.slice(0, 18)}…  ${r.status.padEnd(8)} block ${r.blockNumber}  gas ${r.gasUsed}`);
}
const id = BigInt(identity.agentId);
const reg = BSC_MAINNET.identityRegistry.address;
const owner = await client.readContract({ address: reg, abi: registryAbi, functionName: 'ownerOf', args: [id] });
const wallet = await client.readContract({ address: reg, abi: registryAbi, functionName: 'getAgentWallet', args: [id] });
console.log(`agent #${id} owner  ${owner}`);
console.log(`agent #${id} wallet ${wallet}`);
const ownerOk = owner.toLowerCase() === String(identity.owner).toLowerCase();
console.log(failed === 0 && ownerOk ? `OK: ${txs.length} transactions succeeded; owner matches report/identity-mainnet.json` : `FAILED: ${failed} transaction(s) not successful; owner matches: ${ownerOk}`);
process.exitCode = failed === 0 && ownerOk ? 0 : 1;
