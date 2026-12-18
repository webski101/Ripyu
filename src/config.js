// Network constants. Each one was checked against its official source and on-chain before use.

export const BSC_TESTNET = Object.freeze({
  name: 'bsc-testnet',
  chainId: 97,
  currency: 'tBNB',
  // docs.bnbchain.org, BSC JSON-RPC endpoint page, "BSC Testnet (ChainID 0x61, 97 in decimal)".
  // Checked 2026-12-16: eth_chainId = 0x61, HTTP 200, no redirect.
  rpc: 'https://bsc-testnet-dataseed.bnbchain.org',
  // Explorer as listed for "BNB Chain Testnet" in the Chainlink data-feed directory.
  explorer: 'https://testnet.bscscan.com',
  feeds: Object.freeze({
    // docs.chain.link price-feed addresses, network "BNB Chain Testnet", path "bnb-usd".
    // Checked on-chain 2026-12-17: description() = "BNB / USD", decimals() = 8.
    bnbUsd: Object.freeze({ address: '0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526', description: 'BNB / USD', decimals: 8, heartbeatSec: 3600 }),
  }),
  tokens: Object.freeze({
    // Chainlink CCIP directory, BSC testnet page, fee token "WBNB". Checked on-chain 2026-12-17:
    // name() = "Wrapped BNB", symbol() = "WBNB", decimals() = 18, bytecode has deposit() and transfer().
    // A WBNB payout wraps tBNB 1:1 (deposit), then transfers it: no swap, no price impact.
    WBNB: Object.freeze({ address: '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd', name: 'Wrapped BNB', symbol: 'WBNB', decimals: 18, wrapsNative: true }),
  }),
  // ERC-8004 Identity Registry. Source: github.com/erc-8004/erc-8004-contracts README, "BSC Testnet"
  // (the official reference-contracts repo; ABI from its abis/IdentityRegistry.json).
  // Checked on-chain 2026-12-18: an EIP-1967 proxy (130 bytes of code), name() = "AgentIdentity",
  // symbol() = "AGENT", getVersion() = "2.0.0", eip712Domain() = ("ERC8004IdentityRegistry", "1", 97, itself),
  // supportsInterface(ERC-721) = true, about 3300 agents registered.
  identityRegistry: Object.freeze({ address: '0x8004A818BFB912233c491871b3d84c89A494BD9e', name: 'AgentIdentity', symbol: 'AGENT', eip712Name: 'ERC8004IdentityRegistry', eip712Version: '1' }),
});

// BSC mainnet. Every value checked 2026-12-18, first against its official source, then on-chain
// (chain id 56 at block ~140017930). Used only behind --mainnet --confirm-mainnet --max-spend-usd=<n>.
export const BSC_MAINNET = Object.freeze({
  name: 'bsc-mainnet',
  chainId: 56,
  currency: 'BNB',
  // docs.bnbchain.org, BSC JSON-RPC endpoint page, "BSC Mainnet (ChainID 0x38, 56 in decimal)", first entry.
  // Checked: eth_chainId = 0x38, HTTP 200, no redirect. eth_getLogs is disabled there (the docs say so); not used.
  rpc: 'https://bsc-dataseed.bnbchain.org',
  // Explorer as listed for "BNB Chain Mainnet" in the Chainlink data-feed directory.
  explorer: 'https://bscscan.com',
  feeds: Object.freeze({
    // docs.chain.link price-feed addresses, network "BNB Chain Mainnet", path "bnb-usd": proxy
    // 0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE, aggregator 0xa6E8fEe84f9Bd528aD71917c9DdbB1fd3214f280,
    // heartbeat 27 s, deviation 0.1 %. Checked on-chain: description() = "BNB / USD", decimals() = 8,
    // version() = 6, aggregator() = the documented aggregator.
    // The docs and the chain differ on timing: sampled for 2 minutes, the gaps between updates were 34, 33
    // and 32 s, so readings 27-33 s old are normal. maxAgeSec allows 60 s (one observed gap, plus the
    // mixnet's read delay); the per-run price-move breaker still applies.
    bnbUsd: Object.freeze({ address: '0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE', description: 'BNB / USD', decimals: 8, heartbeatSec: 27, maxAgeSec: 60 }),
  }),
  tokens: Object.freeze({
    // Chainlink CCIP directory, BSC mainnet page, fee token "WBNB". Checked on-chain: name() = "Wrapped BNB",
    // symbol() = "WBNB", decimals() = 18, 3124 bytes of code with deposit(), transfer() and withdraw().
    WBNB: Object.freeze({ address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', name: 'Wrapped BNB', symbol: 'WBNB', decimals: 18, wrapsNative: true }),
  }),
  // ERC-8004 Identity Registry. Source: github.com/erc-8004/erc-8004-contracts README, "BSC Mainnet".
  // Checked on-chain: EIP-1967 proxy (130 bytes), implementation 0x7274e874CA62410a93Bd8bf61c69d8045E399c02
  // (the same as on testnet), name() = "AgentIdentity", symbol() = "AGENT", getVersion() = "2.0.0",
  // eip712Domain() = ("ERC8004IdentityRegistry", "1", 56, itself), supportsInterface(ERC-721) = true.
  identityRegistry: Object.freeze({ address: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432', name: 'AgentIdentity', symbol: 'AGENT', eip712Name: 'ERC8004IdentityRegistry', eip712Version: '1' }),
});

export const NYM = Object.freeze({
  // Entry gateway pinned so the manifest can name it exactly (no wildcard). Chosen by the SDK's own
  // selection in the Phase 0 run; a fixed entry gateway also limits how many gateways ever see
  // this machine's IP (the same reasoning as Tor's entry guards). Override: RIPYU_NYM_GATEWAY.
  preferredGateway: process.env.RIPYU_NYM_GATEWAY || 'EvZ7Ud7QV6fkdxo62AE6wXUGajsRP2yk7bZtEPA4VSmi',
  // Cover traffic and Poisson sending stay ON. Never change these two.
  disableCoverTraffic: false,
  disablePoissonTraffic: false,
  setupDeadlineMs: Number(process.env.RIPYU_SETUP_DEADLINE_MS || 180_000),
});

export const ECHO = Object.freeze({
  ipify: 'https://api.ipify.org?format=json',
});
