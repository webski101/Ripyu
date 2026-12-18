// ERC-8004 agent identity (github.com/erc-8004/erc-8004-contracts, ERC8004SPEC.md).
// The agent gets an ERC-721 identity in the official Identity Registry; its agentURI is a base64
// `data:` URI, so the whole registration file lives on-chain and nothing has to be hosted or fetched.
import { parseAbi, getAddress, decodeEventLog } from 'viem';

/** The subset of the official IdentityRegistry ABI Ripyu uses (signatures as in abis/IdentityRegistry.json). */
export const IDENTITY_ABI = parseAbi([
  'function register() returns (uint256 agentId)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
  'function getVersion() pure returns (string)',
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function supportsInterface(bytes4 interfaceId) view returns (bool)',
  'function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
]);

export const REGISTRATION_TYPE = 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1';
const ERC721_INTERFACE = '0x80ac58cd';

/** `{namespace}:{chainId}:{identityRegistry}` as the spec defines agentRegistry. */
export const agentRegistryId = (chainId, registry) => `eip155:${chainId}:${getAddress(registry)}`;

/**
 * Check that the address really is the ERC-8004 Identity Registry config.js names, on this chain.
 * @param {import('viem').PublicClient} client
 * @param {{ address: string, name: string, symbol: string, eip712Name: string, eip712Version: string }} reg
 * @param {number} chainId
 */
export async function verifyRegistry(client, reg, chainId) {
  const address = getAddress(reg.address);
  const read = (functionName, args = []) => client.readContract({ address, abi: IDENTITY_ABI, functionName, args });
  const code = await client.getCode({ address });
  const [name, symbol, version, erc721, domain] = await Promise.all([read('name'), read('symbol'), read('getVersion'), read('supportsInterface', [ERC721_INTERFACE]), read('eip712Domain')]);
  const problems = [];
  if (!code || code === '0x') problems.push('no code');
  if (name !== reg.name) problems.push(`name() = ${name}`);
  if (symbol !== reg.symbol) problems.push(`symbol() = ${symbol}`);
  if (erc721 !== true) problems.push('not ERC-721');
  if (domain[1] !== reg.eip712Name || domain[2] !== reg.eip712Version) problems.push(`EIP-712 domain ${domain[1]} v${domain[2]}`);
  if (Number(domain[3]) !== chainId) problems.push(`EIP-712 chain id ${domain[3]}`);
  if (getAddress(domain[4]) !== address) problems.push(`EIP-712 verifying contract ${domain[4]}`);
  if (problems.length) throw new Error(`${address} is not the ERC-8004 Identity Registry config.js describes: ${problems.join('; ')}`);
  return { address, contractName: name, symbol, version, eip712: `${domain[1]} v${domain[2]}`, codeBytes: (code.length - 2) / 2 };
}

/**
 * The registration file (ERC8004SPEC.md, "Agent URI and Agent Registration File").
 * @param {{ name: string, description: string, image?: string, services?: { name: string, endpoint: string, version?: string }[] }} profile
 * @param {{ agentId: bigint|number, chainId: number, registry: string }} reg
 */
export function registrationFile(profile, { agentId, chainId, registry }) {
  const file = {
    type: REGISTRATION_TYPE,
    name: profile.name,
    description: profile.description,
    ...(profile.image ? { image: profile.image } : {}),
    services: profile.services ?? [],
    x402Support: false,
    active: true,
    registrations: [{ agentId: Number(agentId), agentRegistry: agentRegistryId(chainId, registry) }],
  };
  if (!Number.isSafeInteger(file.registrations[0].agentId)) throw new Error(`agentId ${agentId} is not a safe integer`);
  return file;
}

/** The spec's on-chain form: `data:application/json;base64,...` (no whitespace, stable key order). */
export const toDataUri = (file) => `data:application/json;base64,${Buffer.from(JSON.stringify(file), 'utf8').toString('base64')}`;

export function fromDataUri(uri) {
  const prefix = 'data:application/json;base64,';
  if (typeof uri !== 'string' || !uri.startsWith(prefix)) return null;
  try {
    return JSON.parse(Buffer.from(uri.slice(prefix.length), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * The agentId minted by a register() transaction, from its receipt's Registered event.
 * @param {{ logs?: { address: string, topics: string[], data: string }[] }} receipt
 * @param {string} registry
 * @param {string} owner
 */
export function agentIdFromReceipt(receipt, registry, owner) {
  for (const l of receipt?.logs ?? []) {
    if (getAddress(l.address) !== getAddress(registry)) continue;
    try {
      const ev = decodeEventLog({ abi: IDENTITY_ABI, data: l.data, topics: l.topics });
      if (ev.eventName === 'Registered' && getAddress(ev.args.owner) === getAddress(owner)) return ev.args.agentId;
    } catch { /* another event of the registry (Transfer, MetadataSet) */ }
  }
  return null;
}

/** Profile file (ripyu.identity.json): only these fields, all plain text, no secrets. */
export function validateProfile(p) {
  const allowed = new Set(['_note', 'name', 'description', 'image', 'services']);
  for (const k of Object.keys(p)) if (!allowed.has(k)) throw new Error(`ripyu.identity.json: unknown field ${k}`);
  if (typeof p.name !== 'string' || !p.name.trim() || p.name.length > 64) throw new Error('ripyu.identity.json: name must be 1-64 characters');
  if (typeof p.description !== 'string' || !p.description.trim() || p.description.length > 600) throw new Error('ripyu.identity.json: description must be 1-600 characters');
  if (p.image !== undefined && (typeof p.image !== 'string' || !/^(https:\/\/|ipfs:\/\/|data:image\/)/.test(p.image))) throw new Error('ripyu.identity.json: image must be an https://, ipfs:// or data:image/ URI');
  for (const s of p.services ?? []) {
    if (typeof s?.name !== 'string' || typeof s?.endpoint !== 'string') throw new Error('ripyu.identity.json: each service needs a name and an endpoint');
    if (/^http:\/\//.test(s.endpoint)) throw new Error(`ripyu.identity.json: plaintext endpoint ${s.endpoint}`);
  }
  const { _note, ...profile } = p;
  return profile;
}
