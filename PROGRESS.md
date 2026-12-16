# Ripyu progress

| Phase | Status |
|---|---|
| 0. Spike | **BLOCKED in the cloud container** (needs a machine with direct internet; see below) |
| 1–7 | not started |

## Phase 0: Spike

### What ran (2026-12-16, Node v22.23.5, `@nymproject/mix-fetch@3.1.2` → `@nymproject/mix-tunnel@0.3.7` → `fake-indexeddb@6.2.9`)

| Step | Result |
|---|---|
| direct echo (`api.ipify.org`) | OK, 272.1 ms. IP `160.79.x.x`: the **cloud container's egress proxy**, not your IP |
| `setupMixTunnel()` | **FAILED**: did not settle within 60000 ms |
| mixnet echo, mixnet `eth_chainId` / `eth_blockNumber` | not reached |
| direct `eth_chainId` | OK, 452.8 ms, `0x61` = 97, HTTP 200, no redirect |
| direct `eth_blockNumber` | OK, 39.3 ms, `0x8dff0e6` |

Acceptance: exit IP differs **FAILED**, chainId 97 over mixnet **FAILED**, setup time **FAILED**.

### Why it is blocked
With socket diagnostics on, the tunnel fetched the Nym API topology (through the container proxy), then
opened `new WebSocket('wss://norway2.nymgateway.com:9001/')` (another run picked
`wss://gateway14.petroff-staking.space:9001/`). The container's egress proxy only carries allow-listed
HTTPS on port 443 and does not support WebSocket upgrades, so the upgrade failed
(`Received network error or non-101 status code`). Gateways are chosen dynamically on port 9001, so
they cannot be allow-listed one by one. This is an environment limit, not a Ripyu or SDK bug.

**Fix:** run `npm ci && npm run spike` on a machine with normal internet access (your laptop). That is
also the only place where the "without mixnet" IP is *your* IP, which the routing report needs.

### Verified facts
- `@nymproject/mix-fetch` latest = 3.1.2 (npm, published 2026-12-14). Pinned exactly; lockfile committed.
- BSC testnet RPC `https://bsc-testnet-dataseed.bnbchain.org`: listed on docs.bnbchain.org (BSC JSON-RPC
  endpoint page, "BSC Testnet (ChainID 0x61, 97 in decimal)"); `eth_chainId` → `0x61`, 0 redirects.
  (`data-seed-prebsc-1-s1.bnbchain.org` is **not** in the current docs, so it is not used.)

### Where the SDK differs from the brief's notes
1. **`setupMixTunnel()` can hang forever.** When the gateway WebSocket fails it neither resolves nor rejects;
   with nothing else on the event loop, Node exits with code 13 ("unsettled top-level await"). Ripyu must
   bound setup with its own deadline and keep a handle alive. The spike now does both.
2. **Second `setupMixTunnel()` call:** nym.com docs say it rejects with `tunnel already initialised`; the
   package's own typings say "Idempotent; safe to call from multiple feature packages". Not yet observed;
   the spike records which. Ripyu will guard with `getTunnelState()` either way.
3. **The tunnel's own bootstrap uses global `fetch` (Nym API) and global `WebSocket` (gateway)** in the
   Node build (`dist/node/node.js`). The guard's fetch/WebSocket patches will see these, which is how the
   bootstrap clearnet exceptions get declared, and the guard must let exactly those through.
4. **DNS (mix-fetch v3):** names are resolved with DoH *inside* the tunnel; defaults are IP-literal
   endpoints `https://9.9.9.9/dns-query`, `https://1.1.1.1/dns-query`, `https://8.8.8.8/dns-query`.
   The gateway hostname itself is resolved by Node outside the tunnel (expected clearnet bootstrap flow).
5. **ethers `mixGetUrl` follows redirects inside the tunnel** (ethers would otherwise make a new
   `FetchRequest` without the `getUrlFunc`). A 301/302/303 on a JSON-RPC POST still breaks the call, so
   the "final RPC URLs only" rule stands.
6. The wasm also embeds Nym API fallbacks (`validator.nymtech.net`, `nymvpn.com/api`, and
   domain-fronted Fastly/Vercel front doors). Phase 1 must observe which ones are actually contacted.
7. `mixFetch` injects a Chrome User-Agent unless the caller sets one; Ripyu will set one generic UA.
8. Nym exit policy restricts destination **ports** at the IPR; BSC RPC on 443 is the safe choice
   (the old `:8545` testnet endpoints would risk being refused).

### Deviation from the brief (needs your OK)
Rule 6 says "SHA-256 of the full IP". With the first two octets shown, an unsalted hash of an IPv4
address has only 65,536 candidates and is reversed instantly, which would publish your IP. `src/util/ip.js`
uses `sha256(RIPYU_IP_SALT + "|" + ip)`; you give a judge the IP and salt privately if they want to verify.

### Network for this cloud session
Personal environment `ripyu` allows: nym.com, github.com, raw.githubusercontent.com, docs.bnbchain.org,
docs.chain.link, api.ipify.org, validator.nymtech.net, bsc-testnet-dataseed.bnbchain.org,
data-seed-prebsc-1-s1.bnbchain.org (the last one is unused; it can be removed).

### Next step
Run the spike on a machine with direct internet and paste the output; then Phase 1. Phases 1–2 (ledger,
compiler, guard, bypass suite) can be built and unit-tested here meanwhile, but their acceptance runs
also need a working tunnel.
