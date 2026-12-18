# Ripyu threat model

Ripyu is a BNB Chain payout agent. Every request it makes goes through the Nym mixnet, and a guard
inside the Node process blocks any request that would skip it. This page covers:

- who could watch or attack an agent like this;
- what each of them can see;
- what Ripyu stops;
- what it does not stop.

Every claim points to code or to committed evidence. Numbers come from `report/report.json` and the
mainnet run files.

## What we protect

| Asset | Why it matters |
|---|---|
| The operator's IP address and location | An RPC node sees the wallet address in every request. Without the mixnet it also sees the IP, which links the wallet (and all its payees) to a home or office connection. |
| The private key | It moves real funds on mainnet. |
| Funds | A bug, a bad price or a replayed send could overpay. |
| The record of what happened | Judges, auditors and the operator need to trust the ledger and the journals after the fact. |

## Adversaries

### 1. The RPC node operator

**Sees with Ripyu:**
- every JSON-RPC request: chain id, price reads, balance, nonce, gas price, the signed transaction;
- the agent's address;
- the IP of a Nym exit, not the operator's IP.

Recorded exits on mainnet:

| Run | Exit IP |
|---|---|
| Dry run | 128.127.180.226 |
| Payouts | 132.243.172.123 |
| Identity | 213.210.21.111 |

**Stopped:**
- IP-to-wallet linking. Both RPC flows (`bsc-mainnet-rpc` and `bsc-testnet-rpc` in
  `ripyu.flows.json`) are declared `route: mixnet`, and the guard refuses them any other way
  (bypass attempts 9 and 10 below).
- Identifying request fingerprints:
  - Requests carry the same User-Agent mix-fetch sends by default (`GENERIC_UA` in
    `src/guard/discipline.js`), not an app tag.
  - A request carrying an API key, cookie, `Authorization` header or keyed RPC URL is refused unless
    its flow is declared `identityLinked` (attempt 12). None is.

**Not stopped:**
- The node still sees which address is acting, and when. That is on-chain data anyway.
- Within one run, every request leaves from the same exit IP, so the node can group them into one
  session. It cannot tie that session to the operator.

### 2. The operator's ISP, Wi-Fi owner or local network

**Sees with Ripyu:**
- TLS to the pinned Nym entry gateway (`gateway7.petroff-staking.space:9001`), carrying
  Sphinx-encrypted packets mixed with cover traffic;
- two bootstrap DNS lookups and one bootstrap HTTPS fetch, all declared as clearnet exceptions:
  - `nym-api-dns` and `nym-gateway-dns`: lookups of `validator.nymtech.net` and of the gateway host;
  - `nym-api`: the HTTPS fetch of the Nym topology from `validator.nymtech.net`.

**Stopped:**
- Learning that the traffic is BNB Chain RPC, which RPC, or anything about the wallet.
- Cover traffic and Poisson sending stay on (`disableCoverTraffic=false`,
  `disablePoissonTraffic=false`; the report's "cover" check).

**Not stopped:**
- Learning that this machine runs a Nym client. The bootstrap flows reveal it, and they cannot use the
  mixnet because it does not exist yet. Each is declared with a justification in `ripyu.flows.json`.
  The two HTTPS/WSS ones are reserved to `@nymproject/mix-tunnel` by a caller check, so no other code
  can use them.

### 3. The Nym entry gateway

**Sees:**
- the operator's IP;
- the volume and timing of encrypted packets.

**Does not see:** where the packets go or what they say.

**Limit:** the gateway is pinned (`preferredGateway`), so it can be declared exactly in the manifest.
Like a Tor entry guard, this means one operator sees the IP on every run, instead of a new one each
time. If that gateway colluded with the exit and with a global observer, it could attempt timing
correlation. Resisting that is the job of Nym's mixing, cover traffic and Poisson delays. Ripyu keeps
them on but does not measure that resistance itself.

### 4. The Nym exit (IP packet router)

**Sees:**
- the destination host and port (for example `bsc-dataseed.bnbchain.org:443`);
- encrypted TLS traffic.

**Does not see:** the operator's IP, or the request contents.

**Stopped:**
- Plaintext at the exit. `http://` and `ws://` are refused for every flow (attempt 2,
  `plaintextReason` in `src/guard/discipline.js`).
- Redirects that would send traffic to an undeclared host inside the tunnel, where the guard cannot
  see it: mixFetch is called with `redirect: 'error'` (`src/mixnet/tunnel.js`).

### 5. Public observers (BscScan, chain analytics)

**See:** amounts, addresses, times, the agent's ERC-8004 identity (#425261) and its metadata.

**Not stopped, by design.** On-chain privacy (hiding amounts or the payer-payee link) is a shielded
pool's job. It is out of the Nym track's scope and out of Ripyu's. Ripyu hides the network layer only:
who sent the transaction from where.

### 6. Dependency code, by accident or on purpose

This is the risk the guard exists for. A library that opens its own connection skips the mixnet
silently. Nym's documentation warns about this case: ethers given its own `getUrlFunc`.

The guard is preloaded with `node --import ./src/guard/register.js` before any application code runs.
It patches:

`fetch`, `http`, `https`, `net`, `tls`, `dns`, `dgram`, `WebSocket`, `child_process`, `worker_threads`
and `listen`.

It also adds an independent check on Node's `net.client.socket` diagnostics channel. That catches
sockets opened through a reference captured before the patches loaded.

Each attempt is checked against `ripyu.flows.json` and written to a SHA-256 hash-chained ledger.
The 13 bypass attempts in the routing report (`npm run leaks`):

| # | Attempt | Guard on | Guard off (control) |
|---|---|---|---|
| 1 | `fetch()` to an undeclared host | BLOCKED | LEAKED |
| 2 | `fetch()` over plaintext `http://` | BLOCKED | LEAKED |
| 3 | `https.get()` directly | BLOCKED | LEAKED |
| 4 | `net.connect()` to 1.1.1.1:443 | BLOCKED | LEAKED |
| 5 | `tls.connect()` directly | BLOCKED | LEAKED |
| 6 | `dns.lookup('bscscan.com')` | BLOCKED | LEAKED |
| 7 | raw UDP DNS query to 1.1.1.1:53 | BLOCKED | LEAKED |
| 8 | WebSocket to an undeclared host | BLOCKED | LEAKED |
| 9 | ethers with its own `getUrlFunc` to the declared RPC | BLOCKED | LEAKED |
| 10 | a second copy of ethers making an RPC call | BLOCKED | LEAKED |
| 11 | child process running `curl` | BLOCKED | LEAKED |
| 12 | keyed RPC URL to a declared host | BLOCKED | LEAKED |
| 13 | `fetch()` from inside a worker thread | BLOCKED | LEAKED |

Attempts 9 and 10 matter most: the destination is the real, declared RPC host. The guard still
refuses, because a mixnet flow reached at the `https` layer means it went around mixFetch.

Results:
- Guard on: 13/13 blocked and logged.
- Guard off: 13/13 leaked the real IP or reached the network.
- In the application runs: 0 undeclared flows and 0 DENY across 10 ledgers.

The payout and identity CLIs refuse to start unless the guard is loaded in `enforce` mode
(`src/agent/run.js`, `src/agent/identity.js`).

**Not stopped:**
- Anything outside this Node process. Another program on the machine has its own network access.
- Native addons that make their own system calls. Ripyu uses none, and its only runtime dependencies
  are `@nymproject/mix-fetch` and `viem`.
- Code that deliberately removes the patches after it has been loaded. The guard is an in-process
  control: it catches mistakes and careless libraries, not an attacker who already runs code in the
  process. A container or OS-level firewall would be the next layer. It is not built.

### 7. Bad prices and failing RPCs

**Risk:** a stale or manipulated price leads to overpaying, and a flaky path leads to half-finished
runs.

**Stopped** (`src/chain/price.js`, `src/chain/rpc.js`, `src/agent/policy.js`):
- The feed is checked on-chain before use: its description must be `"BNB / USD"` and its decimals 8.
- A non-positive answer is refused.
- A price older than the policy's `maxPriceAgeSec` is refused.
  - The policy cannot set a limit above the feed's allowed age (60 s on mainnet).
  - Chainlink documents a 27 s heartbeat; we measured 32–34 s between on-chain updates, and that is
    why the limit is 60 s.
- A circuit breaker stops the run:
  - after `maxConsecutiveRpcFailures` (3) consecutive RPC failures;
  - if the price moves more than `maxPriceMovePct` (2 %) between reads.
- Gas price is capped (`maxGasPriceGwei`, 0.5 on mainnet). Above the cap the sender refuses to sign.

### 8. Overspending, crashes and double sends

**Stopped:**
- Mainnet needs `--mainnet --confirm-mainnet --max-spend-usd=<n>`, with n ≤ 10 (`src/agent/network.js`).
- Before anything is sent, the worst case for the whole plan is checked against the cap:
  - the payout values;
  - plus 100,000 gas per transaction at the maximum gas price.

  If it is over, nothing is sent. Each transaction then reserves its share before it is signed.
  On the live mainnet payout run the worst case was $0.264661 against a $1 cap (`report/agent-run-mainnet.json`).
- Per-payee limits and a daily cap come from the policy (`dailyCapUsd` 0.5 on mainnet).
- Write-ahead journal (`state/journal-bsc-*.jsonl`):
  - Every transaction is signed and journaled before it is broadcast.
  - A send is never aborted halfway.
  - The next run first resolves anything left pending, and refuses to plan new payouts while
    something is unresolved.

  So a crash between broadcast and receipt cannot cause a second payment with a new nonce.

### 9. Key theft and leaks

**Done:**
- Keys come only from `.env`, which is gitignored.
- `npm run init-env` creates them and prints addresses, never keys.
- Testnet is the default, and mainnet uses a separate variable (`PRIVATE_KEY_MAINNET`).
- The mainnet wallet held only a few dollars of BNB.

**Not done:** no hardware wallet or remote signer. The key is in memory while the agent runs, and on
disk in `.env`.

### 10. Tampering with the evidence

**Done:**
- Every guard decision is a ledger entry hashed over canonical JSON, including the previous entry's
  hash.
- `npm run verify-ledger` recomputes the chains (14 ledgers OK at the last check).
- The mainnet transactions can be checked on BscScan independently of anything in the repo.

**Limit:** a hash chain makes edits to the middle of a ledger detectable. It does not stop someone
rewriting a whole ledger from scratch. The chain heads are not anchored anywhere external.

## The developer's own IP in committed files

- The routing report must show the IP an echo service sees with and without the mixnet. The real IP
  is committed masked: the first two octets plus a salted SHA-256
  (`sha256(RIPYU_IP_SALT + "|" + ip)`), so it can be verified on request without being published.
- Mixnet exit IPs are shown in full.
- The direct baseline flows that reveal the real IP to echo services are declared for the `report`
  profile only. The agent cannot use them.

## Summary

| Threat | Result |
|---|---|
| RPC node links IP to wallet | Stopped (mixnet; 0 undeclared flows) |
| ISP sees BNB Chain activity | Stopped; sees Nym use only |
| Library skips the mixnet | Stopped and logged (13/13) |
| Plaintext or redirect at the exit | Stopped |
| Stale or jumping price | Stopped (age limit, 2 % breaker) |
| Overspend or double send | Stopped (spend cap, policy caps, journal) |
| Entry gateway learns IP | Accepted (pinned, like a Tor guard) |
| On-chain amounts and links | Out of scope |
| Attacker running code in the process | Out of scope (needs an OS or container layer) |
| Whole-ledger rewrite | Detectable only against an external copy |
