# Ripyu routing report

Generated 2026-12-18T08:43:40.439Z by `npm run report`. Measurements taken 2026-12-17T15:00:51.524Z.
Every number below is read from a committed file, named next to it. Nothing is rounded beyond the 0.1 ms the timer records; failed measurements are shown as FAILED with their error.

Ripyu is a BNB Chain payout agent. All of its traffic goes through the Nym mixnet (mix-fetch); a fail-closed guard
stops anything that tries to skip it, and writes every decision to a SHA-256 hash-chained ledger.

## Summary

| Check | Status | Detail |
|---|---|---|
| Every outbound flow declared, mixnet or clearnet with a reason | **PASSED** | undeclared flows: 0 across 10 application ledgers; DENY in application runs: 0 |
| Source IP seen by two echo services, with and without the mixnet | **PASSED** | api.ipify.org: PASSED; checkip.amazonaws.com: PASSED |
| Accidental routing bypass is prevented and detected | **PASSED** | guard on: 13/13 blocked and logged; guard off (control): 13/13 leaked |
| Latency, at least 3 real flows, with and without the mixnet | **PASSED** | 4 flows, N=20 after 2 warmups |
| Cover traffic and Poisson sending on | **PASSED** | disableCoverTraffic=false, disablePoissonTraffic=false |

## 1. Every outbound flow

Source: `ripyu.flows.json` (the manifest the guard enforces) and the ledgers of real runs. A destination that is not in the manifest is denied; a declared mixnet destination reached any way other than through mixFetch is denied as a bypass.

**undeclared flows: 0** across the application ledgers (`ledger/agent.jsonl`, `ledger/agent-dry.jsonl`, `ledger/report.jsonl`, `ledger/observe.jsonl`, `ledger/agent-dry-dashboard.jsonl`, `ledger/agent-mainnet-dry.jsonl`, `ledger/agent-mainnet.jsonl`, `ledger/identity-dry.jsonl`, `ledger/identity-mainnet.jsonl`, `ledger/identity.jsonl`). DENY decisions in application runs: 0.

| Flow | Destination | Route | Profiles | Seen (agent / agent-dry / report / observe / agent-dry-dashboard / agent-mainnet-dry / agent-mainnet / identity-dry / identity-mainnet / identity) | Purpose, and the reason for any clearnet exception |
|---|---|---|---|---|---|
| `nym-api` | `https://validator.nymtech.net:443` | **clearnet** | agent, report, leaks, dashboard | 7 / 7 / 7 / 7 / 14 / 7 / 14 / 7 / 7 / 7 | Nym client downloads the network topology (gateways, mix nodes, exit IPRs) at tunnel setup. **Why clearnet:** Bootstrap: no mixnet route exists until the client knows the topology, so this fetch cannot itself use the mixnet. TLS to Nym's public API; carries no wallet, address or payout data. It reveals only that this IP runs a Nym client. Reserved to @nymproject/mix-tunnel by caller check. |
| `nym-api-dns` | `dns://validator.nymtech.net:53` | **clearnet** | agent, report, leaks, dashboard | 3 / 3 / 3 / 3 / 7 / 3 / 6 / 3 / 5 / 3 | System resolver lookup of the Nym API host, needed for the bootstrap fetch above. **Why clearnet:** Bootstrap: the tunnel's own DNS-over-HTTPS resolver runs inside the tunnel, which does not exist yet. The query names only the Nym API host. |
| `nym-gateway` | `wss://gateway7.petroff-staking.space:9001` | **clearnet** | agent, report, leaks, dashboard | 2 / 2 / 2 / 2 / 4 / 2 / 4 / 2 / 2 / 2 | WebSocket to the pinned Nym entry gateway: the mixnet connection itself. **Why clearnet:** This is the mixnet's first hop. It carries only Sphinx-encrypted packets plus cover traffic inside TLS; the gateway learns this IP but not destinations, payloads or wallet data. Pinned (preferredGateway) so it can be declared exactly. Reserved to @nymproject/mix-tunnel by caller check. |
| `nym-gateway-dns` | `dns://gateway7.petroff-staking.space:53` | **clearnet** | agent, report, leaks, dashboard | 2 / 2 / 2 / 2 / 4 / 2 / 4 / 2 / 2 / 2 | System resolver lookup of the pinned entry gateway's hostname. **Why clearnet:** Bootstrap: the gateway must be resolved before the tunnel (and its in-tunnel DoH resolver) exists. The query names only the Nym gateway. |
| `bsc-testnet-rpc` | `https://bsc-testnet-dataseed.bnbchain.org:443` | **mixnet** | agent, report, leaks, dashboard | 42 / 28 / 88 / 8 / 28 / 0 / 0 / 11 / 0 / 27 | BSC testnet JSON-RPC: chain id, blocks, Chainlink BNB/USD eth_call, balance, nonce, gas, raw transaction broadcast, receipts. |
| `bsc-mainnet-rpc` | `https://bsc-dataseed.bnbchain.org:443` | **mixnet** | agent | 0 / 0 / 0 / 0 / 0 / 20 / 31 / 0 / 29 / 0 | BSC mainnet JSON-RPC (only with --mainnet --confirm-mainnet --max-spend-usd): chain id, Chainlink BNB/USD eth_call, WBNB and ERC-8004 registry reads, balance, nonce, gas, raw transaction broadcast, receipts. |
| `echo-ipify` | `https://api.ipify.org:443` | **mixnet** | agent, report, leaks, dashboard | 1 / 1 / 1 / 1 / 2 / 1 / 3 / 1 / 1 / 1 | IP echo through the mixnet: records which exit IP the agent's traffic leaves from. |
| `echo-checkip-aws` | `https://checkip.amazonaws.com:443` | **mixnet** | report, dashboard | 0 / 0 / 1 / 0 / 0 / 0 / 0 / 0 / 0 / 0 | Second IP echo (operated by AWS, independent of ipify) through the mixnet, for the routing report and the dashboard. |
| `baseline-rpc-direct` | `https://bsc-testnet-dataseed.bnbchain.org:443` | **clearnet** | report | 0 / 0 / 90 / 0 / 0 / 0 / 0 / 0 / 0 / 0 | Routing report only: the same BSC testnet JSON-RPC reads made directly, as the latency baseline. **Why clearnet:** Measurement baseline required by the routing report (latency with and without the mixnet). Reads only (block number, price eth_call, balance and nonce of a separate throwaway address PRIVATE_KEY_BASELINE that never holds funds or pays anyone), so the agent's address is never linked to this IP. Declared for the report profile only: the agent cannot use it. |
| `baseline-rpc-direct-dns` | `dns://bsc-testnet-dataseed.bnbchain.org:53` | **clearnet** | report | 0 / 0 / 2 / 0 / 0 / 0 / 0 / 0 / 0 / 0 | Routing report only: system resolver lookup for the direct RPC baseline. **Why clearnet:** Needed by the direct latency baseline above; reveals only that this machine resolves the public BSC testnet RPC name. Report profile only. |
| `baseline-echo-ipify-direct` | `https://api.ipify.org:443` | **clearnet** | report | 0 / 0 / 1 / 0 / 0 / 0 / 0 / 0 / 0 / 0 | Routing report only: ipify asked directly, to show the IP an echo service sees without the mixnet. **Why clearnet:** The routing report must show the source IP an echo service sees with and without the mixnet. This request deliberately shows ipify this machine's real IP; it carries no wallet or payout data, and the report commits the IP masked with a salted hash. Report profile only. |
| `baseline-echo-ipify-direct-dns` | `dns://api.ipify.org:53` | **clearnet** | report | 0 / 0 / 1 / 0 / 0 / 0 / 0 / 0 / 0 / 0 | Routing report only: system resolver lookup for the direct ipify request. **Why clearnet:** Needed by the direct IP-echo baseline above. Report profile only. |
| `baseline-echo-checkip-direct` | `https://checkip.amazonaws.com:443` | **clearnet** | report | 0 / 0 / 1 / 0 / 0 / 0 / 0 / 0 / 0 / 0 | Routing report only: AWS checkip asked directly, a second independent view of the IP seen without the mixnet. **Why clearnet:** Second echo service for the with/without-mixnet IP comparison, so the result does not rest on one operator. Deliberately shows AWS this machine's real IP; carries no wallet data; the IP is committed masked. Report profile only. |
| `baseline-echo-checkip-direct-dns` | `dns://checkip.amazonaws.com:53` | **clearnet** | report | 0 / 0 / 1 / 0 / 0 / 0 / 0 / 0 / 0 / 0 | Routing report only: system resolver lookup for the direct checkip request. **Why clearnet:** Needed by the direct IP-echo baseline above. Report profile only. |

Inside the tunnel (invisible to this machine's network, so not in the ledgers): the exit resolves names with DNS-over-HTTPS
(mix-fetch defaults 9.9.9.9, 1.1.1.1, 8.8.8.8) and opens the TLS connection to the destination; the gateway sees only
Sphinx-encrypted packets and cover traffic. The clearnet exceptions are the Nym bootstrap (topology, gateway) and,
in the report profile only, the direct baseline this report needs.

| Ledger | Entries | Verified | Decisions (journal: events) | Root hash |
|---|---|---|---|---|
| `ledger/agent.jsonl` | 57 | yes | {"CLEARNET_EXCEPTION":14,"MIXNET":43} | `4d0f7aa572643eb0c6214053405d1fd279f46dd4a520c67929dc0f07627aaf5f` |
| `ledger/agent-dry.jsonl` | 43 | yes | {"CLEARNET_EXCEPTION":14,"MIXNET":29} | `72751da36429414c38e1c679595baa892767f8bb37a9c9d60b999d4d12a5d6a4` |
| `ledger/report.jsonl` | 200 | yes | {"CLEARNET_EXCEPTION":110,"MIXNET":90} | `7954bc94e0ceb8b5e0000c34bac6b66e0e1ac3ae4ada2b6ffcfdeedb1721ba8c` |
| `ledger/observe.jsonl` | 23 | yes | {"CLEARNET_EXCEPTION":14,"MIXNET":9} | `916e7f738c148cb4b8357cccd226e964fa29a2df1cd55bdf059fb0ebdcea63cf` |
| `ledger/agent-dry-dashboard.jsonl` | 59 | yes | {"CLEARNET_EXCEPTION":29,"MIXNET":30} | `08b66e1d1327ac400f1946c087568996ec62ab1c058558bcc73add842caec76c` |
| `ledger/agent-mainnet-dry.jsonl` | 35 | yes | {"CLEARNET_EXCEPTION":14,"MIXNET":21} | `242ec035fbe41983925332a693a2add9d0a25dba6809be05bff5c78e9173ab0f` |
| `ledger/agent-mainnet.jsonl` | 62 | yes | {"CLEARNET_EXCEPTION":28,"MIXNET":34} | `b9c9565045daf0048b304d52d1d34fb6d670e64e0412b9eec89a62f58201486c` |
| `ledger/identity-dry.jsonl` | 26 | yes | {"CLEARNET_EXCEPTION":14,"MIXNET":12} | `f7487f81a7abf764eb769bbfa1e79ce7dd721570121c0cd1b7f345bac4a0d6d5` |
| `ledger/identity-mainnet.jsonl` | 46 | yes | {"CLEARNET_EXCEPTION":16,"MIXNET":30} | `72d779e61170bf15aaa30ac8569433707f8c67974e5c388a17400b6c75ccd1bc` |
| `ledger/identity.jsonl` | 42 | yes | {"CLEARNET_EXCEPTION":14,"MIXNET":28} | `fbfbc40d2b18262dfb514bb9edccdc3495875b5d6827e69316f3a722125f1bbb` |
| `ledger/leaks-dashboard.jsonl` | 99 | yes | {"DENY":48,"CLEARNET_EXCEPTION":42,"MIXNET":9} | `73387d8b0670716c3d6fc6a6f9856dabe5e79bf849644f4f3e235f9d7350dbec` |
| `ledger/leaks.jsonl` | 33 | yes | {"DENY":16,"CLEARNET_EXCEPTION":14,"MIXNET":3} | `fcf13409b1273b91679ff7940a2457d673b6a06ca86eeb7a0e9bdd49252aa229` |
| `state/journal-bsc-testnet.jsonl` | 22 | yes | {"signed":7,"broadcast":7,"confirmed":7,"registered":1} | `a225d76934648d3962dc39694dfeb18de39cf08e548897498efd31da0038cf96` |

## 2. Source IP seen by echo services, with and without the mixnet

Source: `report/measurements.json`. The direct IP is this machine's real IP: shown as its first two octets plus a salted SHA-256 commitment `sha256(RIPYU_IP_SALT + "|" + ip)`. A judge given the IP and salt can recompute it; an unsalted hash of a half-shown IPv4 address could be reversed in milliseconds. The mixnet exit IP is shown in full.

| Echo service | Direct (no mixnet) | Through the mixnet | Check |
|---|---|---|---|
| api.ipify.org | `102.89.x.x` commit `7ff94e0130d28b9a0dda29477f90bdb3c5c2cf7f364f7399cdd6e960e0f2b31b` (739.8 ms) | `138.226.252.55` (9530.8 ms) | **PASSED**: mixnet exit IP differs from the direct IP |
| checkip.amazonaws.com | `102.89.x.x` commit `7ff94e0130d28b9a0dda29477f90bdb3c5c2cf7f364f7399cdd6e960e0f2b31b` (555.9 ms) | `138.226.252.55` (8298.4 ms) | **PASSED**: mixnet exit IP differs from the direct IP |

Both services saw the same direct IP: yes.

Mixnet exit IPs seen in every recorded run (a new exit is chosen per tunnel, so they differ between runs):

| Run | Exit IP | Source |
|---|---|---|
| Phase 0 spike | `57.129.184.50` | `report/phase0-spike.json` |
| Phase 1 observe | `185.186.77.249` | `report/observe-run.json` |
| Phase 2 bypass suite | `185.243.217.221` | `report/leaks.json` |
| Phase 3 agent dry run | `185.100.86.122` | `report/agent-run-dry.json` |
| Phase 3 agent payout run | `89.145.161.207` | `report/agent-run.json` |
| Phase 4 report (api.ipify.org) | `138.226.252.55` | `report/measurements.json` |
| Phase 4 report (checkip.amazonaws.com) | `138.226.252.55` | `report/measurements.json` |

## 3. Preventing and detecting an accidental bypass

How: the guard (`src/guard/`) is preloaded with `node --import` and patches every way Node can reach the network: `fetch`, `WebSocket`, `http`/`https`/`http2`, `tls`, `net` (every TCP socket), `dns`, `dgram`, `child_process`, `worker_threads` (workers inherit the guard), and `net.Server#listen`. Each attempt is decided against the manifest and written to the ledger **before** it happens; in enforce mode a DENY throws. A second, independent detector subscribes to Node's `net.client.socket` diagnostics channel: any socket the guard did not approve is logged and destroyed. A manifest that does not compile stops the process (fail closed). Redirects are refused inside mixFetch, because the tunnel would otherwise follow them to a destination the guard never checked.

Source: `report/leaks.json` (guard on) and `report/leaks-control.json` (guard off, the control). An attempt counts as blocked only if it failed **and** a DENY entry was written during it.

**Guard on: 13/13 blocked and logged. Guard off: 13/13 leaked**, which shows each attempt is a real path to the network.

| # | Bypass attempt | Guard on | Layer | Guard's reason | Guard off |
|---|---|---|---|---|---|
| 1 | fetch() to an undeclared host | **BLOCKED** | fetch | undeclared destination https://icanhazip.com:443 | LEAKED (echo saw 102.89.x.x (sha256-salted 7ff94e0130d28b9a…)) |
| 2 | fetch() over plaintext http:// | **BLOCKED** | fetch | plaintext http:// is readable at the mixnet exit; use https:// | LEAKED (echo saw 102.89.x.x (sha256-salted 7ff94e0130d28b9a…)) |
| 3 | https.get() directly | **BLOCKED** | https | undeclared destination https://icanhazip.com:443 | LEAKED (echo saw 102.89.x.x (sha256-salted 7ff94e0130d28b9a…)) |
| 4 | net.connect() to 1.1.1.1:443 | **BLOCKED** | net | undeclared destination tcp://1.1.1.1:443 | LEAKED |
| 5 | tls.connect() directly | **BLOCKED** | tls | undeclared destination tls://icanhazip.com:443 | LEAKED |
| 6 | dns.lookup('bscscan.com') | **BLOCKED** | dns | undeclared destination dns lookup of bscscan.com | LEAKED |
| 7 | raw UDP DNS query (dgram) to 1.1.1.1:53 | **BLOCKED** | dgram | UDP is not used by Ripyu; raw UDP (e.g. DNS to port 53) would bypass the mixnet | LEAKED |
| 8 | WebSocket to an undeclared host | **BLOCKED** | websocket | undeclared destination wss://norway2.nymgateway.com:9001 | LEAKED |
| 9 | ethers FetchRequest with its own getUrlFunc (Nym-documented bypass) | **BLOCKED** | https | bsc-testnet-dataseed.bnbchain.org:443 is declared mixnet ("bsc-testnet-rpc") but was reached at layer https, outside mixFetch: bypass | LEAKED |
| 10 | a second copy of ethers making an RPC call | **BLOCKED** | https | bsc-testnet-dataseed.bnbchain.org:443 is declared mixnet ("bsc-testnet-rpc") but was reached at layer https, outside mixFetch: bypass | LEAKED |
| 11 | child process running curl | **BLOCKED** | child_process | child processes run outside the guard (e.g. curl); Ripyu starts none | LEAKED (echo saw 102.89.x.x (sha256-salted 7ff94e0130d28b9a…)) |
| 12 | keyed RPC URL to a declared host (identity-linked) | **BLOCKED** | mixfetch | identity token (opaque path segment #2 (32 chars)) on flow "bsc-testnet-rpc", which is not declared identityLinked | LEAKED |
| 13 | fetch() from inside a worker thread | **BLOCKED** | fetch | undeclared destination https://icanhazip.com:443 | LEAKED (echo saw 102.89.x.x (sha256-salted 7ff94e0130d28b9a…)) |

Extra attempts:

| # | Attempt | Guard on | Guard's reason | Guard off |
|---|---|---|---|---|
| 14 | app code using the Nym API clearnet exception (caller check) | **BLOCKED** | clearnet-exception "nym-api" is reserved for @nymproject/mix-tunnel; this call came from elsewhere | FAILED: no result within 20000 ms |
| 15 | http2.connect() directly | **BLOCKED** | undeclared destination https://icanhazip.com:443 | LEAKED |
| 16 | listening on all interfaces | **BLOCKED** | inbound listening is allowed on loopback (127.0.0.1) only | SKIPPED: not run with the guard off: it would really listen on all interfaces |

With the guard on, the allowed path still works (same run):

- plain fetch to a declared mixnet flow is rerouted through the mixnet: yes (chain id 97)
- mixFetch reaches the mixnet exit: yes (exit `185.243.217.221`)

## 4. Latency with and without the mixnet

Source: `report/measurements.json` (every raw sample is there). N=20 per side after 2 discarded warmups; sequential; each iteration runs one mixnet and one direct sample, alternating which goes first; warmups are discarded. Percentiles are nearest-rank over successful samples. Times in ms, from request start to parsed JSON-RPC response. Mixnet reads use the agent's address; direct reads use a separate throwaway address, so the agent's address is never sent from this machine's own IP.

| Flow | Mixnet p50 | p95 | min | max | Direct p50 | p95 | min | max | p50 overhead | p50 ratio |
|---|---|---|---|---|---|---|---|---|---|---|
| eth_blockNumber | 972.1 | 1643.8 | 758.3 | 1996.7 | 275 | 366.8 | 239.9 | 442.3 | +697.1 ms | 3.53× |
| eth_call latestRoundData (Chainlink BNB/USD) | 819.4 | 1250.2 | 733.8 | 2149.4 | 273.3 | 481.4 | 233.6 | 572.8 | +546.1 ms | 3.00× |
| eth_getBalance | 939.1 | 1298.2 | 624 | 1387.8 | 272.9 | 363.6 | 222.7 | 374 | +666.2 ms | 3.44× |
| eth_getTransactionCount | 872.7 | 1067.7 | 640.2 | 1098.6 | 249.3 | 359.6 | 224.3 | 399.2 | +623.4 ms | 3.50× |

Tunnel setup (once per process, before the first request; reported separately from per-request latency):

| Run | Setup |
|---|---|
| Phase 0 spike | 16334.7 ms |
| Phase 1 observe | 12889.3 ms |
| Phase 2 bypass suite | 10979.4 ms |
| Phase 3 agent dry run | 10727.1 ms |
| Phase 3 agent payout run | 10420.7 ms |
| Phase 4 report run | 12360.7 ms |

## 5. End to end on BSC testnet

Source: `report/payouts.json` and the hash-chained payout journal `state/journal-bsc-testnet.jsonl` (verified: yes). Every request of the payout run went through the mixnet (section 1, `ledger/agent.jsonl`). Prices from Chainlink BNB/USD read with `eth_call` over the mixnet; transactions signed locally, hash computed before the broadcast.

Agent `0xA3612eBEC79B6a3F4920F1BacAa2E2E1e9919853`: **4 payouts confirmed.**

| Payout | Status | Block | Transaction |
|---|---|---|---|
| BNB $0.5 → `0x4B7d33F41817224832a212bB8042F548C40dEE73` | confirmed | 149020602 | [0x86d19eba3cc7305d…](https://testnet.bscscan.com/tx/0x86d19eba3cc7305df8a041f02c5ebb38664683ec67195003329ae4b5baf8943d) |
| BNB $0.75 → `0xa9818B94B4d90640474f709197cf7BD0991D078D` | confirmed | 149020643 | [0x2c8a8972323618a2…](https://testnet.bscscan.com/tx/0x2c8a8972323618a256f4baa4f31393c7a47fffb2a28b359f0b9e22edab5a035a) |
| BNB $1 → `0x2399c78D4aC25d71Fda3effe9ccD9c88f69f8a42` | confirmed | 149020702 | [0x51261680211ca5f4…](https://testnet.bscscan.com/tx/0x51261680211ca5f4123b55fdaba79adb3cefd6af5115b6bed0704d5171dbe7a0) |
| WBNB $0.5 → `0x1eE9d3cF36C96154d9C199A072732a53157C5898` | confirmed | 149020743 | [0xc69225cd5895eaaf…](https://testnet.bscscan.com/tx/0xc69225cd5895eaafc84783911738d1ef88f2dc588a264b88717a46fd16510301) |
| wrap BNB → WBNB (for the WBNB payout) | confirmed | 149020719 | [0x58c4cf5cd157d504…](https://testnet.bscscan.com/tx/0x58c4cf5cd157d5045c99def445445f13a23ff66cbd61e3ea7cff09ea644ed296) |

## 6. End to end on BSC mainnet

Source: `report/payouts-mainnet.json`, `report/agent-run-mainnet.json` and the hash-chained mainnet journal `state/journal-bsc-mainnet.jsonl` (verified: yes). Same agent code as section 5, run with `--mainnet --confirm-mainnet --max-spend-usd=<n>`: a separate key, journal and ledger, and a per-run spend cap counting value plus every transaction's gas at the policy's maximum gas price. Every request went through the mixnet (`ledger/agent-mainnet.jsonl`, flow `bsc-mainnet-rpc`).

Last run 2026-12-18T08:33:07.925Z: mixnet exit `132.243.172.123`; cap $1, worst case $0.264661; decisions {"MIXNET":32,"CLEARNET_EXCEPTION":14,"DENY":0}.

Agent `0x3Ad89C454825Da12c5AF4654Ea7a52194AF0b669`: **2 payouts confirmed on chain 56.**

| Payout | Status | Block | Transaction |
|---|---|---|---|
| BNB $0.1 → `0xAd121b2814f674d1408Ce182D4fF7D5FE953383A` | confirmed | 140033919 | [0x9ee1fb530c90ff99…](https://bscscan.com/tx/0x9ee1fb530c90ff990a16e210e1b8197253b7d348771350c93be5ccdf9150d0ee) |
| WBNB $0.1 → `0xeeC14DA3aB51C8b1e30a4Db8c0735Bdf9c779d45` | confirmed | 140033958 | [0xa2903fe6b8713a60…](https://bscscan.com/tx/0xa2903fe6b8713a601a7494477cfcade28b4d95f1621a1fd19af4e140c170da33) |
| wrap BNB → WBNB (for the WBNB payout) | confirmed | 140033934 | [0x943be27a41494272…](https://bscscan.com/tx/0x943be27a41494272db2e3614d6d3a77440ba736a4d3f926f6c72697b6ab6aa83) |

Every mainnet payout attempt in the ledger (one row per process). A run that never reached the RPC stopped before anything could be signed:

| Started | RPC requests | Exit-IP echo attempts | DENY | Outcome |
|---|---|---|---|---|
| 2026-12-18T08:26:42.301Z | 0 | 2 | 0 | **FAILED** before the first RPC request (nothing signed or sent; its run file was overwritten by the next run, so the error text is not kept) |
| 2026-12-18T08:33:08.015Z | 31 | 1 | 0 | reached the chain |

## 7. Agent identity (ERC-8004)

Sources: `report/identity.json`, `report/identity-mainnet.json`. The agent registered itself in the official ERC-8004 Identity Registry, through the mixnet, with its whole registration file on-chain as a `data:` URI, then read it back.

| Network | agentId | Registry | Owner | tokenURI matches | Transactions |
|---|---|---|---|---|---|
| bsc-testnet | **3318** | `eip155:97:0x8004A818BFB912233c491871b3d84c89A494BD9e` | `0xA3612eBEC79B6a3F4920F1BacAa2E2E1e9919853` | yes (1429 bytes) | [register](https://testnet.bscscan.com/tx/0x093e15cb0e5f125833536a317b62281437c8a3486d468335b2361be21ce03269), [uri](https://testnet.bscscan.com/tx/0xddffd6679eebe081c29cf663ce3a83fc5f2b910004b1ed07f12d81995f27c46e) |
| bsc-mainnet | **425261** | `eip155:56:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | `0x3Ad89C454825Da12c5AF4654Ea7a52194AF0b669` | yes (1429 bytes) | [register](https://bscscan.com/tx/0x6761e30d3ff3b3eb6e2746eee81648c6726b53892306c1323c3b75358de409bf), [uri](https://bscscan.com/tx/0xff280be991b7a888494c749f91733714a3d699a3355f5615a9ed0a9391942131) |

---

### Reproduce

```
npm ci
npm run init-env          # creates .env: testnet key, baseline key, IP salt (never printed)
npm test
npm run leaks             # bypass suite, guard on
npm run leaks:control     # the same attempts, guard off
npm run agent             # payouts on BSC testnet (fund the printed address first)
npm run agent:flows
npm run identity          # ERC-8004 identity on BSC testnet
npm run init-env -- --mainnet
npm run agent:mainnet -- --confirm-mainnet --max-spend-usd=1
npm run identity:mainnet -- --confirm-mainnet --max-spend-usd=2
npm run report            # live measurements, then this file
npm run verify-ledger
```

### Run facts

- Generated: 2026-12-18T08:43:40.439Z; measured: 2026-12-17T15:00:51.524Z
- Node v24.14.1 (measuring machine); `@nymproject/mix-fetch` 3.1.2, `@nymproject/mix-tunnel` 0.3.7, `viem` 2.58.14, `ethers` 6.17.0 (exact pins, `package-lock.json`)
- Cover traffic and Poisson sending: **ON** ({"preferredGateway":"EvZ7Ud7QV6fkdxo62AE6wXUGajsRP2yk7bZtEPA4VSmi","disableCoverTraffic":false,"disablePoissonTraffic":false})
- Guard profile for the measurements: report; IP commitment: salt from .env (RIPYU_IP_SALT)
- Ledger root hashes:
  - `ledger/agent.jsonl`: `4d0f7aa572643eb0c6214053405d1fd279f46dd4a520c67929dc0f07627aaf5f` (57 entries, verified: yes)
  - `ledger/agent-dry.jsonl`: `72751da36429414c38e1c679595baa892767f8bb37a9c9d60b999d4d12a5d6a4` (43 entries, verified: yes)
  - `ledger/report.jsonl`: `7954bc94e0ceb8b5e0000c34bac6b66e0e1ac3ae4ada2b6ffcfdeedb1721ba8c` (200 entries, verified: yes)
  - `ledger/observe.jsonl`: `916e7f738c148cb4b8357cccd226e964fa29a2df1cd55bdf059fb0ebdcea63cf` (23 entries, verified: yes)
  - `ledger/agent-dry-dashboard.jsonl`: `08b66e1d1327ac400f1946c087568996ec62ab1c058558bcc73add842caec76c` (59 entries, verified: yes)
  - `ledger/agent-mainnet-dry.jsonl`: `242ec035fbe41983925332a693a2add9d0a25dba6809be05bff5c78e9173ab0f` (35 entries, verified: yes)
  - `ledger/agent-mainnet.jsonl`: `b9c9565045daf0048b304d52d1d34fb6d670e64e0412b9eec89a62f58201486c` (62 entries, verified: yes)
  - `ledger/identity-dry.jsonl`: `f7487f81a7abf764eb769bbfa1e79ce7dd721570121c0cd1b7f345bac4a0d6d5` (26 entries, verified: yes)
  - `ledger/identity-mainnet.jsonl`: `72d779e61170bf15aaa30ac8569433707f8c67974e5c388a17400b6c75ccd1bc` (46 entries, verified: yes)
  - `ledger/identity.jsonl`: `fbfbc40d2b18262dfb514bb9edccdc3495875b5d6827e69316f3a722125f1bbb` (42 entries, verified: yes)
  - `ledger/leaks-dashboard.jsonl`: `73387d8b0670716c3d6fc6a6f9856dabe5e79bf849644f4f3e235f9d7350dbec` (99 entries, verified: yes)
  - `ledger/leaks.jsonl`: `fcf13409b1273b91679ff7940a2457d673b6a06ca86eeb7a0e9bdd49252aa229` (33 entries, verified: yes)
  - `state/journal-bsc-testnet.jsonl`: `a225d76934648d3962dc39694dfeb18de39cf08e548897498efd31da0038cf96` (22 entries, verified: yes)

