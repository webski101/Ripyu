# Ripyu progress

| Phase | Status |
|---|---|
| 0. Spike | **PASSED** 2026-12-17 on the developer's Windows machine (`report/phase0-spike.json`) |
| 1. Ledger, manifest, guard (observe) | **PASSED** 2026-12-17 (`ledger/observe.jsonl`, `report/observed-flows.json`) |
| 2. Enforce, discipline, bypass suite | **PASSED** 2026-12-17: 13/13 blocked and logged; guard off: 13/13 leak (`report/leaks.json`, `report/leaks-control.json`) |
| 3. Payout agent on BSC testnet | **PASSED** 2026-12-17: 4/4 payouts confirmed (3 BNB + 1 WBNB), 0 undeclared flows, all ledgers verify (`report/payouts.json`, `report/observed-flows-agent.json`) |
| 4. `npm run report` | **PASSED** 2026-12-17: all 5 report checks PASSED (`docs/ROUTING_REPORT.md`, `report/report.json`, `report/measurements.json`) |
| 5. Dashboard | **PASSED** 2026-12-18: bypass suite and payout dry run from the dashboard through the real mixnet; 84/84 tests pass; headless Chromium at 1440/700/400 px: 0 external requests, 0 page errors, no horizontal overflow |
| 6. Stretch | **Mainnet PASSED** 2026-12-18: 2 payouts confirmed on BSC mainnet through the mixnet (BNB and WBNB, $0.20, cap $1), and Ripyu is ERC-8004 agent **#425261** on mainnet (**#3318** on testnet); all checked independently on-chain; routing report sections 6 and 7. One earlier mainnet attempt FAILED at the exit-IP check before any RPC request (nothing signed). Docker kill switch: not started |
| 7. Docs | not started |

## Phase 6: Stretch goals

### BSC mainnet (`npm run agent:mainnet`, `npm run identity:mainnet`)
**Verified before use (rule 1), 2026-12-18. Official source first, then on-chain from the cloud container (direct RPC):**

| What | Value | Official source | On-chain check |
|---|---|---|---|
| RPC | `https://bsc-dataseed.bnbchain.org` | docs.bnbchain.org JSON-RPC page, "BSC Mainnet (ChainID 0x38, 56 in decimal)" | `eth_chainId` = 0x38, HTTP 200, no redirect; gas price 0.05 gwei |
| Chainlink BNB/USD | `0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE` | docs.chain.link price-feed addresses, BNB Chain Mainnet, `bnb-usd` | `description()` = "BNB / USD", `decimals()` = 8, `version()` = 6, `aggregator()` = `0xa6E8fEe84f9Bd528aD71917c9DdbB1fd3214f280` (the documented aggregator); price $431.0955164 |
| WBNB | `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c` | Chainlink CCIP directory, BSC mainnet, fee token WBNB | `name()` = "Wrapped BNB", `symbol()` = "WBNB", `decimals()` = 18; 3124 bytes with `deposit()`, `transfer()`, `withdraw()` |
| ERC-8004 IdentityRegistry | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | github.com/erc-8004/erc-8004-contracts README, "BSC Mainnet" | EIP-1967 proxy (130 bytes), implementation `0x7274e874CA62410a93Bd8bf61c69d8045E399c02` (same as testnet), AgentIdentity / AGENT / 2.0.0, EIP-712 ("ERC8004IdentityRegistry", "1", 56, itself), ERC-721 |

**Where the docs and the chain differ:** Chainlink documents a 27 s heartbeat for the mainnet BNB/USD feed. Sampled
every 3 s for 2 minutes, the gaps between updates were **34, 33 and 32 s**, and readings up to 33 s old were normal.
A strict 27 s staleness limit would refuse good prices about a fifth of the time. `config.js` records the documented
27 s and allows 60 s (`maxAgeSec`: one observed gap plus the mixnet's read delay); the price-move breaker (2 % on
mainnet) still stops a run on a jump.

**Rules (rule 4):**
- Testnet unless all three flags are given: `--mainnet --confirm-mainnet --max-spend-usd=<n>`; any one alone, or
  `--confirm-mainnet`/`--max-spend-usd` without `--mainnet`, exits 2 before any network. The cap must be above 0 and
  at most $10 (`src/agent/network.js`).
- Spend cap, worst case: value sent plus every transaction's gas bound at the policy's **maximum** gas price
  (0.5 gwei, 10x today's), in USD at the Chainlink price. Checked for the whole plan before anything is signed, and
  reserved again before every transaction (`SpendCap`). Identity: 2.5M gas bound per transaction.
- Key `PRIVATE_KEY_MAINNET` from `.env` only, a new wallet made by `npm run init-env -- --mainnet` that only ever
  holds a few cents. Its own journal (`state/journal-bsc-mainnet.jsonl`), ledgers (`ledger/agent-mainnet.jsonl`,
  `ledger/identity-mainnet.jsonl`) and reports (`report/agent-run-mainnet.json`, `report/payouts-mainnet.json`,
  `report/identity-mainnet.json`).
- The mainnet RPC is a declared **mixnet** flow (`bsc-mainnet-rpc`), profile `agent` only.
- Demo plan (`payees.mainnet.json`, `ripyu.policy.mainnet.json`, written by `init-env -- --mainnet`): two payouts of
  $0.10, one BNB and one WBNB (wrap, then transfer); daily cap $0.50. The payee keys are kept in `.env`
  (`PAYEE_KEY_MAINNET_1/2`), so the $0.20 can be recovered.

**Tests: 100/100** (`test/mainnet.test.js`, 9 new): flag rules; spend-cap integer math; policy network match and
mainnet age limit; both CLIs refuse incomplete flags, a cap over $10 and a missing key before any network; payouts
against an in-memory chain 56 at the mainnet addresses: a $0.25 cap stops the run before signing (worst case $0.26),
a $1 cap pays both with `bscscan.com` links and a separate journal; mainnet dry run; identity: a $0.50 cap refuses
`register()` (worst case $0.54), a $2 cap registers in `eip155:56:0x8004A169…`.

### Mainnet live run: PASSED (developer's Windows machine, Node v24.14.1, 2026-12-18)
Funding: the new agent wallet `0x3Ad89C454825Da12c5AF4654Ea7a52194AF0b669` received 0.002012056157204951 BNB
(checked on-chain before any run).

**1. `npm run agent:mainnet:dry -- --confirm-mainnet --max-spend-usd=1`, 08:25 UTC: PASSED.** Exit 128.127.180.226;
chain id 56; feed "BNB / USD" $431.76659, **29 s old** (a strict 27 s limit would have refused it: the measured
behaviour from the feed sampling above); WBNB verified (3124 bytes); plan 2 payouts, $0.20; worst case $0.264765
against the $1 cap; both signed, nothing sent. Decisions MIXNET 21, CLEARNET_EXCEPTION 14, DENY 0
(`ledger/agent-mainnet-dry.jsonl`, `report/agent-run-mainnet-dry.json`).

**2. First `npm run agent:mainnet`, 08:26:42 UTC: FAILED before the first RPC request.** From
`ledger/agent-mainnet.jsonl` (process 3972): the tunnel came up (14 Nym bootstrap decisions), the exit-IP echo was
tried twice (08:26:57 and the retry at 08:27:21), and the process made **no** RPC request: no balance read, nothing
signed, the journal's first entry is from the next run. Its run file was overwritten by the next run, so the error
text was not kept (most likely the exit-IP timeout seen once in Phase 5, but that is not recorded, so it is not
claimed). Fixed: a failed run is now also written to `report/failed/<run>-<start time>.json`
(`src/util/run-file.js`, tested), so it can never be overwritten again. The routing report lists every attempt.

**3. `npm run agent:mainnet -- --confirm-mainnet --max-spend-usd=1`, 08:33 UTC: PASSED.** Tunnel 10316.6 ms;
exit **132.243.172.123**; chain id 56; price $431.07132358 (9 s old); worst case $0.264661 against the $1 cap.
- BNB $0.10 → payee 1: [`0x9ee1fb53…d0ee`](https://bscscan.com/tx/0x9ee1fb530c90ff990a16e210e1b8197253b7d348771350c93be5ccdf9150d0ee), block 140033919, 21,000 gas.
- wrap: [`0x943be27a…aa83`](https://bscscan.com/tx/0x943be27a41494272db2e3614d6d3a77440ba736a4d3f926f6c72697b6ab6aa83), block 140033934, 45,038 gas.
- WBNB $0.10 → payee 2: [`0xa2903fe6…da33`](https://bscscan.com/tx/0xa2903fe6b8713a601a7494477cfcade28b4d95f1621a1fd19af4e140c170da33), block 140033958, 46,794 gas.
- Decisions MIXNET 32, CLEARNET_EXCEPTION 14, DENY 0.

**4. `npm run identity:mainnet -- --confirm-mainnet --max-spend-usd=2`, 08:35 UTC: PASSED.** Tunnel 31352.6 ms (the
IPR handshake took 17.5 s); exit **213.210.21.111**; registry verified on chain 56; price $431.544 (31 s old).
Spend cap: $0.53943 reserved per transaction (2.5M gas at 0.5 gwei), $1.07886 of $2 in total.
- `register()`: [`0x6761e30d…09bf`](https://bscscan.com/tx/0x6761e30d3ff3b3eb6e2746eee81648c6726b53892306c1323c3b75358de409bf), block 140034407, 106,883 gas → **agentId 425261**.
- `setAgentURI`: [`0xff280be9…2131`](https://bscscan.com/tx/0xff280be991b7a888494c749f91733714a3d699a3355f5615a9ed0a9391942131), block 140034469, 1,088,811 gas.
- Read back: `tokenURIMatches: true`, agent wallet = the agent, 1429 bytes.
- Decisions MIXNET 30, CLEARNET_EXCEPTION **16**, DENY 0. The 2 extra are DNS lookups of `validator.nymtech.net`
  (declared flow `nym-api-dns`) during two later Nym topology fetches at 08:36:05 and 08:36:08; the other runs'
  later topology fetches made no new DNS lookup. Nothing undeclared.

**`npm run verify-ledger`:** all 14 ledgers OK, including `ledger/agent-mainnet.jsonl` (62 entries, root
`b9c9565045daf0048b304d52d1d34fb6d670e64e0412b9eec89a62f58201486c`), `ledger/identity-mainnet.jsonl` (46, root
`72d779e61170bf15aaa30ac8569433707f8c67974e5c388a17400b6c75ccd1bc`) and `state/journal-bsc-mainnet.jsonl` (16, root
`c8a5f1d5638f6ad98af828ffaddd122960af23db6d1a77bf083aa60929287959`).

### Mainnet, checked independently (cloud container, direct mainnet RPC)
- All 5 transactions: `status: success`, chain id 56, from the agent, at 0.05 gwei; the wrap decodes as `deposit()`
  and the WBNB payout as `transfer(0xeeC14DA3…9d45, 231980172490971)`.
- Payee 1 holds 0.000231980172490971 BNB, payee 2 holds 0.000231980172490971 WBNB: exactly what the agent sent.
- The payouts cost the agent 0.000469601944981942 BNB, which is exactly the value sent (0.000463960344981942) plus
  gas (112,832 x 0.05 gwei), to the wei: about $0.20. The identity cost 0.0000597847 BNB (about $0.026).
- `ownerOf(425261)` and `getAgentWallet(425261)` = the agent; `tokenURI(425261)` is byte-for-byte the file built from
  `ripyu.identity.json` with `registrations: [{ agentId: 425261, agentRegistry: "eip155:56:0x8004A169…a432" }]`.
- `npm run report:build` (offline): all 5 checks PASSED; undeclared flows 0 across 10 application ledgers; new
  sections "6. End to end on BSC mainnet" (with every attempt, including the failed one) and "7. Agent identity".
- IPs in the mainnet files: only the three mixnet exits. Tests: 100/100.

### ERC-8004 agent identity (`npm run identity`, `npm run identity:dry`)
**Registry, verified before use (rule 1):**
- Source: the official reference-contracts repo, github.com/erc-8004/erc-8004-contracts, README section
  "BSC Testnet": IdentityRegistry `0x8004A818BFB912233c491871b3d84c89A494BD9e`. ABI from its `abis/IdentityRegistry.json`;
  registration-file format from its `ERC8004SPEC.md`.
- On-chain, 2026-12-18 (BSC testnet, chain id 97): EIP-1967 proxy (130 bytes of code, implementation
  `0x7274e874ca62410a93bd8bf61c69d8045e399c02`), `name()` = "AgentIdentity", `symbol()` = "AGENT",
  `getVersion()` = "2.0.0", `eip712Domain()` = ("ERC8004IdentityRegistry", "1", 97, the registry itself),
  `supportsInterface(0x80ac58cd)` = true; agentIds up to about 3317 already registered. Simulated `register()`
  from the agent: next agentId 3318, 108,899 gas.
- The agent re-checks all of this through the mixnet on every run (`registry.verify`) and stops if anything differs.

**What it does:**
1. Same start as the payout agent: guard enforcing (profile `agent`), tunnel, exit-IP check, chain id 97.
2. Recovers any unresolved journaled transaction first (same journal as the payouts, so nonces never collide).
3. `register()` once, through the same write-ahead Sender as payouts (signed and journaled before the
   broadcast, never aborted, lookup before any rebroadcast of the same bytes). The agentId is read from the
   receipt's `Registered` event (this registry, this owner only) and journaled.
4. Checks `ownerOf(agentId)` is the agent, then sets `agentURI` with `setAgentURI` to the registration file as a
   base64 `data:` URI (the spec's fully on-chain form; nothing hosted, nothing fetched): type
   `https://eips.ethereum.org/EIPS/eip-8004#registration-v1`, name, description, an inline SVG image, empty
   `services`, `x402Support: false`, `active: true`, `registrations: [{ agentId, agentRegistry: "eip155:97:0x8004A818…" }]`.
   About 1429 bytes.
5. Reads `tokenURI` back and compares it with the file; reads `getAgentWallet`. Writes `report/identity.json`.
6. Re-running sends nothing if the on-chain file already matches `ripyu.identity.json`.
- `ripyu.identity.json` is the public profile. It is published on-chain, so it holds nothing private; `services` is
  empty on purpose (adding a public endpoint such as the repo URL is the developer's choice).
- Dry run: simulates `register()` (predicted agentId), signs it, sends and journals nothing.
- The dashboard shows the identity (agentId, registry, owner, both transactions) once `report/identity.json` exists.
- Gas: `register()` ~109k; the URI ~1.2M at most. At 0.1 gwei that is about 0.00013 tBNB; the budget check
  requires 2.5M gas worth of balance first.

**Tests (8 new, 91/91 total):** spec shape and data-URI round trip; profile validation; agentId parsing ignores
other contracts and other owners; CLI dry run; full register + setAgentURI + read-back against an in-memory
registry; an impostor contract is refused before anything is signed; mainnet flags refused.

**Bug found and fixed:** the step logger let a result field called `name` overwrite the step's own name. The
WBNB check in the committed Phase 3/5 payout run files therefore shows as `"name": "Wrapped BNB"` instead of
`wbnb.verify` (the check itself ran and passed). Those evidence files are left as they were; new runs name it correctly.

### Dry run: PASSED (developer's Windows machine, Node v24.14.1, 2026-12-18)
`npm run identity:dry`: tunnel 24152 ms; exit IP 185.100.84.202; chain id 97; `registry.verify` ok (AgentIdentity,
2.0.0, 130 bytes of code); journal empty; simulated `register()` predicted agentId 3318; `register()` signed, not
sent; agentURI 1429 bytes. Decisions: MIXNET 12, CLEARNET_EXCEPTION 14 (Nym bootstrap), DENY 0
(`ledger/identity-dry.jsonl`, `report/identity-dry.json`).

### Live run: PASSED (developer's Windows machine, Node v24.14.1, 2026-12-18 06:23 UTC)
`npm run identity`:
- tunnel 10171.7 ms, cover traffic and Poisson sending on; exit IP **185.246.188.201**; chain id 97;
  `registry.verify` ok; journal had nothing to recover; balance 0.09365837989921044 tBNB against a 0.00025 tBNB gas bound.
- `register()`: [`0x093e15cb…3269`](https://testnet.bscscan.com/tx/0x093e15cb0e5f125833536a317b62281437c8a3486d468335b2361be21ce03269),
  block 149145086, 106,883 gas, 1 broadcast. agentId from the receipt's `Registered` event: **3318**.
- `ownerOf(3318)` = the agent `0xA3612eBEC79B6a3F4920F1BacAa2E2E1e9919853`.
- `setAgentURI`: [`0xddffd667…c46e`](https://testnet.bscscan.com/tx/0xddffd6679eebe081c29cf663ce3a83fc5f2b910004b1ed07f12d81995f27c46e),
  block 149145123, 1,088,799 gas, 1 broadcast. Both at 0.1 gwei.
- Read back: `tokenURIMatches: true`, `getAgentWallet` = the agent, 1429 bytes.
- Decisions: MIXNET 28, CLEARNET_EXCEPTION 14 (Nym bootstrap), DENY 0.
- `npm run verify-ledger`: all 10 ledgers OK; `ledger/identity.jsonl` 42 entries, root
  `fbfbc40d2b18262dfb514bb9edccdc3495875b5d6827e69316f3a722125f1bbb`; payout journal 22 entries (the identity
  transactions and the `registered` fact share it with the payouts).

### Checked independently (cloud container, direct BSC testnet RPC, 2026-12-18)
- Both receipts: `status: success`, from the agent, to the registry; the receipt parser gives agentId 3318.
- `ownerOf(3318)` and `getAgentWallet(3318)` = `0xA3612eBEC79B6a3F4920F1BacAa2E2E1e9919853`.
- `tokenURI(3318)` is byte-for-byte the file built from `ripyu.identity.json` (1429 bytes); decoded: type
  `…eip-8004#registration-v1`, name "Ripyu", `registrations: [{ agentId: 3318, agentRegistry: "eip155:97:0x8004A818BFB912233c491871b3d84c89A494BD9e" }]`.
- `npm run report:build` (offline, no new measurements): all 5 checks PASSED; undeclared flows 0 across 7
  application ledgers, now including `identity-dry` and `identity`; DENY in application runs 0.
- IPs in the identity files: only the two mixnet exit IPs (shown in full by design). 91/91 tests pass.

## Phase 5: Dashboard (`npm run dashboard`)

### Built
- `src/dashboard/server.js`: plain `node:http`, run under the enforcing guard in the `dashboard` profile.
  It listens on 127.0.0.1 only (the listen patch denies anything else) and makes no outbound request.
- **Live stream (SSE)** of every ledger in `ledger/` plus the payout journal: the last 300 entries, then
  new lines as they are appended, polled every 500 ms by byte offset, reading complete lines only.
  Colour-coded: mixnet green, clearnet exception amber, blocked red, payout journal blue. Filters by decision.
- **Panels:** the routing report's five checks, the declared flows with mixnet/clearnet/blocked counts
  from all ledgers and the reason for each clearnet exception, the IP table, latency bars, payouts with
  explorer links, and every ledger with its root hash and whether it verifies.
- **Buttons:** bypass suite, payout dry run, run payouts (asks for confirmation; same journal as the command
  line, so nobody is paid twice), verify ledgers. One task at a time, and its output streams into the console.
  Dashboard runs write their own files (`ledger/leaks-dashboard.jsonl`, `ledger/agent-dashboard.jsonl`,
  `report/agent-run-dashboard.json`, ...) so they never overwrite the evidence the routing report cites.
  The report builder now treats every non-bypass ledger as an application ledger.
- **Zero external requests:** the CSP is `default-src 'none'; script-src 'self'; style-src 'self';
  connect-src 'self'; ...`, with no inline script or style. Data is rendered with `textContent` only, since
  ledger hosts can be attacker-chosen. The only outside URL is the explorer link prefix (a link, not a request).
- **Local web security:** Host must be `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding gets 421).
  Actions need a same-site Origin plus a per-run token embedded in the page (CSRF gets 403).

### Redesign (after review: "a standard, beautiful web3 site")
- Dark web3 layout: sticky nav with guard, network and stream status; a hero with a headline built from the
  report (`13 of 13 bypasses blocked`) and an animated route diagram (agent → entry → 3 mix layers → exit →
  BSC RPC, cover traffic, the blocked direct route); a KPI strip; check cards; live feed next to the Run panel
  and console; "what the other side sees" IP cards plus the exit IP of every recorded run; the 13 bypass
  attempts (guard on vs control); a latency chart (p50 bars, p95 markers, hover/focus tooltips, legend, table
  view); payout cards with exact wei amounts; flows; ledger cards.
- The page counts its own outside requests with the browser's Resource Timing and shows the number in the hero.
- Fonts are bundled (`src/dashboard/public/fonts/`, Inter and JetBrains Mono, SIL OFL licences included) and
  served by the dashboard; the CSP gained only `font-src 'self'`. Still no inline script or style.
- Chart colours (mixnet `#1aae8c`, direct `#8f80ff`) pass the dataviz palette validator on the `#0c1018` surface.
- Every number shown comes from `report/report.json`, `report/payouts.json` or the ledgers, at the precision
  they were recorded (the latency KPI shows the worst ratio, 3.53×, not a rounded one).
- Motion stops under `prefers-reduced-motion`; tables stack on phones; targets are at least 40–44 px.
- Checked again here: bypass suite (no tunnel) and verify run from the page buttons, 16 DENY rows streamed
  in, 0 external requests. The container run files were deleted.

### How the buttons run code: guarded children (`src/guard/children.js`)
The guard denies every child process. The one exception, in the **dashboard profile only**, is Node itself
running a `.js` script inside the repository (not node_modules). The guard rewrites that call to
`node --import <guard> <script> ...` with `RIPYU_GUARD=enforce`, and strips `NODE_OPTIONS` and `RIPYU_MANIFEST`.
Shells, curl, `node -e`, extra node options, `--ripyu-guard=off|observe` and `--ripyu-manifest=` stay denied.
The child decides and logs its own traffic in its own ledger. Inside the bypass suite (profile `leaks`),
`curl` is still blocked: checked from the dashboard run.

### Guard hole found and fixed in this phase
**Worker threads could switch their own guard off.** A worker's `argv` option is appended to
`process.argv`, and the guard read `--ripyu-guard=` from there, so `new Worker(code, { argv:
['--ripyu-guard=off'] })` came up unguarded. Reproduced, then fixed: in worker threads the guard ignores
argv and takes its settings only from the environment the worker patch copies from the parent. Regression
test: argv off, env off and an argv profile switch all stay `enforce`/`agent`, and the request is denied.

### Checked here (cloud container, headless Chromium, `RIPYU_DASHBOARD_NO_TUNNEL=1` for the bypass suite)
- 13 page requests, all to `http://127.0.0.1:8799/`; **external: 0; CSP violations or page errors: 0**.
- "Verify ledgers": all OK. "Run bypass suite": 13/13 blocked and logged, extras 3/3; 16 DENY rows appeared
  in the live feed. The files from this container run were deleted (no tunnel here, so they are not evidence).
- curl checks: wrong Host gives 421, no token 403, foreign Origin 403.

### Tests: 84/84 (`test/children.test.js`, `test/dashboard.test.js`, exit-IP retry in `test/agent-run.test.js`)
- The guarded-child rule: allowed and denied cases.
- End to end in the dashboard profile: curl and `node -e` denied; a guarded child's own guard blocks its
  undeclared fetch and logs it as `agent`/`enforce`.
- The worker-argv hole.
- The server: CSP, no external URL loads, no inline script or style, no `innerHTML`, Host/Origin/token
  checks, a verify task streamed over SSE to exit code 0, and the bundled fonts (no font CDN, no external `url()`).

### Developer's machine, 2026-12-17 (Windows, Node v24.14.1)
- `npm test`: 82/83. The concurrent-worker ledger test now passes on Windows (the lock fix works).
  The one failure was in the test, not the code: it expected `ledger/agent.jsonl`, and Windows prints
  `ledger\agent.jsonl`. The verify task itself exited 0 with every ledger OK. Fixed: the test accepts both separators.
- Bypass suite run from the dashboard, through the real tunnel (setup 18155.3 ms, cover traffic and Poisson on):
  13/13 blocked and logged, extras 3/3, mixnet exit 148.113.203.3 (`ledger/leaks-dashboard.jsonl`,
  `report/leaks-dashboard.json`). No real IP in either file (checked).
- `npm run verify-ledger`: all 7 OK, including the new `ledger/leaks-dashboard.jsonl` (33 entries).
- Second bypass-suite run from the dashboard (15:43 UTC): 13/13 blocked, extras 3/3, tunnel 13278.4 ms,
  exit 5.188.183.170. `ledger/leaks-dashboard.jsonl` now has 66 entries and verifies.
- Network tab (screenshot): the page's own requests are the 9 to `http://127.0.0.1:8787` (page, app.css,
  app.js, two fonts, state, flows, report, stream). The other entries (`inpage.js`, `pageProvider.js`,
  `injected.js`, ...) are scripts injected by the browser's wallet extensions, not requests made by the page.
- Third bypass-suite run from the dashboard (15:51 UTC): 13/13, exit 198.50.144.35; ledger 99 entries, verifies.
- **Payout dry run from the dashboard, 2026-12-18 05:23 UTC: FAILED.** The right task started, the tunnel came up
  (11981.7 ms, cover traffic and Poisson on), then the mixnet exit-IP echo failed inside the tunnel with
  `Error: operation timed out` (an auto-discovered exit, 1 of 642 candidates). The agent stopped there, as designed:
  nothing was planned, signed or sent (decisions: MIXNET 1, CLEARNET_EXCEPTION 15, DENY 0). Exit code 1.
- Change after that run: the exit-IP echo (a read-only GET) is retried once in the same tunnel. A first failure
  is printed as `[retry]` and kept in the run file (`attempts`, `failures`), not hidden; two failures still stop the
  run before anything is signed. Test added.
- **Payout dry run from the dashboard, 2026-12-18 05:27 UTC: PASSED** (exit code 0). Tunnel 14211.4 ms, exit-IP
  echo through the mixnet on the first attempt (exit 213.183.63.103), chain id 97, feed `BNB / USD` verified,
  price 431.12167451 USD (age 194 s), WBNB contract checked, budget check passed (balance 0.09365837989921044 BNB,
  need 0.006428709683584261 BNB), 4 payouts planned and signed as `dry-run`, nothing sent. Decisions:
  MIXNET 29, CLEARNET_EXCEPTION 14, DENY 0 (`ledger/agent-dry-dashboard.jsonl`, `report/agent-run-dry-dashboard.json`).
- `npm run verify-ledger`: all 8 ledgers OK. Undeclared flows in the dashboard dry-run ledger: 0.
- Routing report rebuilt offline with the new ledger: still 5/5 PASSED; undeclared flows 0 across 5 application
  ledgers (the dashboard bypass-suite ledger stays in the bypass section). No unmasked direct IP anywhere (checked).
- Layout fix after the developer's screenshot: the live feed scrolled sideways on narrow screens; long hosts
  and reasons now wrap (page overflow 0 from 320 px to 1440 px).

### Acceptance (to run on the developer's machine)
Open the dashboard, open the browser's Network tab, run the bypass suite (with the tunnel) and a payout
dry run, and confirm every request goes to 127.0.0.1. `npm test` there also confirms the Windows ledger-lock fix.

## Phase 4: Routing report (`npm run report`)

### Built
- `npm run report` = `report:measure` (live, guard enforcing, profile `report`, ledger `ledger/report.jsonl`,
  writes `report/measurements.json`) then `report:build` (offline, writes `docs/ROUTING_REPORT.md` and
  `report/report.json`). The builder exits 1 if a required check is FAILED or NOT MEASURED, and still writes
  the report with those sections marked.
- **Flow inventory:** every manifest flow with its route, its profiles and its counts in each application
  ledger, plus the reason for every clearnet exception. `undeclared flows` is counted across agent,
  agent-dry, report and observe (the bypass suite's deliberate DENYs are in their own section). Every
  ledger is listed with its root hash and whether it verifies.
- **Direct baseline, declared:** six new clearnet exceptions limited to the `report` profile (RPC, ipify,
  checkip, each with its DNS lookup), each with a justification. The agent profile still blocks or
  reroutes them (checked: agent `fetch` to the RPC is rerouted to the mixnet; agent DNS of api.ipify.org is DENY).
- **IP echo:** `api.ipify.org` plus `checkip.amazonaws.com` (second operator; AWS docs give
  `https://checkip.amazonaws.com/` as the way to find your public IP), each directly and through the mixnet.
  The direct IP is only ever written masked with its salted commitment. If a "mixnet" echo returns the
  direct IP, it is masked too and the check FAILS. Before writing, the script checks its own output for any
  raw direct IP. The report also lists the exit IP of every earlier run.
- **Latency:** eth_blockNumber, Chainlink `latestRoundData` eth_call, eth_getBalance, eth_getTransactionCount;
  N=20 per side after 2 discarded warmups; each iteration runs one mixnet and one direct sample, alternating
  which goes first; nearest-rank p50/p95 plus min and max over successful samples; failed samples are counted
  and shown with their error; every raw sample is in `report/measurements.json`. Mixnet reads use the agent
  address, direct reads use the `PRIVATE_KEY_BASELINE` address. Tunnel setup is reported separately,
  with the setup time of every earlier run.
- **Bypass section:** the guard's mechanism, the 13 attempts (guard on vs guard off), the 3 extras and the
  positive checks, all read from `report/leaks*.json`. **End to end:** the payouts table from `report/payouts.json`.
- **Footer:** ledger root hashes, Node and package versions, the cover/Poisson settings (from the tunnel's
  recorded options), the date and the reproduce commands.

### Guard gap found and fixed in this phase
mix-fetch follows HTTP redirects **inside the tunnel**, so a redirect could reach a host the guard never
checked. Ripyu's `mixFetch` wrapper now always sends `redirect: 'error'` (or `'manual'` if the caller asks
for it); mix-fetch forwards `redirect` (README, `dist/request.js`).

### Tests (`test/report.test.js`)
- The measurement script runs under the real enforcing guard, with the tunnel faked and a fake global fetch
  loaded before the guard (so the guard wraps it exactly as it wraps the real one). Direct requests are logged
  as the report-only clearnet flows, and there is no DENY and no undeclared flow.
- The direct IP never appears unmasked, in the file or on the console.
- A "mixnet" echo that returns the direct IP fails and stays masked.
- The script refuses to run in the agent profile.
- Percentiles and stats are checked, and the builder's output is checked on fixture data, including partial
  and total failures shown as FAILED.
- A bug in my own tests is fixed: the guard resolves `--ripyu-ledger` relative to the project root, so a
  relative test ledger was written into the real `ledger/` folder. The tests now pass absolute paths. No
  committed ledger was changed (checked with `git status`); the stray file was deleted.

### Acceptance: PASSED (developer's Windows machine, Node v24.14.1, measured 2026-12-17 15:00 UTC)
```
[tunnel] ready in 12360.7 ms (cover traffic and Poisson on: true)
[echo] api.ipify.org          direct 102.89.x.x (commit 7ff94e0130d2…)  |  mixnet 138.226.252.55  ->  PASSED
[echo] checkip.amazonaws.com  direct 102.89.x.x (commit 7ff94e0130d2…)  |  mixnet 138.226.252.55  ->  PASSED
[latency] eth_blockNumber                              mixnet ok 20/20 p50 972.1 ms | direct ok 20/20 p50 275 ms
[latency] eth_call latestRoundData (Chainlink BNB/USD) mixnet ok 20/20 p50 819.4 ms | direct ok 20/20 p50 273.3 ms
[latency] eth_getBalance                               mixnet ok 20/20 p50 939.1 ms | direct ok 20/20 p50 272.9 ms
[latency] eth_getTransactionCount                      mixnet ok 20/20 p50 872.7 ms | direct ok 20/20 p50 249.3 ms
decisions this run: {"MIXNET":90,"CLEARNET_EXCEPTION":110,"DENY":0}

PASSED  Every outbound flow declared, mixnet or clearnet with a reason: undeclared flows: 0 across 4 application ledgers; DENY in application runs: 0
PASSED  Source IP seen by two echo services, with and without the mixnet: api.ipify.org: PASSED; checkip.amazonaws.com: PASSED
PASSED  Accidental routing bypass is prevented and detected: guard on: 13/13 blocked and logged; guard off (control): 13/13 leaked
PASSED  Latency, at least 3 real flows, with and without the mixnet: 4 flows, N=20 after 2 warmups
PASSED  Cover traffic and Poisson sending on: disableCoverTraffic=false, disablePoissonTraffic=false

npm run verify-ledger: all 6 OK (ledger/report.jsonl: 200 entries, root 7954bc94e0ceb8b5e0000c34bac6b66e0e1ac3ae4ada2b6ffcfdeedb1721ba8c)
```
- Full numbers (p50/p95/min/max, nearest rank, all 20/20 OK on both sides): mixnet p50 819.4–972.1 ms vs
  direct 249.3–275 ms, i.e. +546.1 to +697.1 ms, or 3.00–3.53× the direct time. Tunnel setup is separate: 12360.7 ms.
- Checked from the cloud container after the push: no unmasked home IP anywhere in `report/`, `ledger/`,
  `docs/` or `state/`. The report was rebuilt offline from the same `measurements.json`; the only changes
  were the ratio format (`3×` became `3.00×`) and the generation timestamp.

### Open issue from this run (fixed, needs one Windows run of `npm test` to confirm)
`npm test` on Windows: 74/75. The ledger's concurrent-worker test failed with `EPERM` opening the lock file.
On Windows, opening a file that another thread is deleting fails with EPERM/EACCES/EBUSY
("delete pending") instead of EEXIST. This could also have hit a real run with a worker thread appending
to the ledger. Fix: those codes now mean "lock held, retry", and the lock release retries too. 75/75 on
Linux; the Windows race can't be reproduced there. The Phase 3 Windows harness fix is confirmed:
all 6 agent CLI tests and all guard tests passed on Windows.

## Phase 3: Payout agent on BSC testnet

### Built
- `ripyu.policy.json`: network `bsc-testnet` (anything else is refused), daily cap $5, price staleness
  limit 3600 s (checked against the feed heartbeat at load), price-move limit 5%, breaker at 3
  consecutive RPC failures, gas price cap 5 gwei, address allowlist.
- `payees.json`: `{address, usd, maxUsd, token?, label?}`. Four demo payees ($0.50, $0.75, $1.00 in BNB;
  $0.50 in WBNB) at fresh addresses whose keys were discarded at creation (testnet funds sent there are gone).
- `src/agent/policy.js`: validation, then the plan: allowlist, one payout per payee and token per UTC day
  (a re-run never pays twice), per-payee cap (`maxUsd`, per day), daily cap. USD to wei is exact integer
  arithmetic: `wei = usd_micro * 10^(18+8) / (answer * 10^6)`, rounded down.
- `src/chain/rpc.js`: JSON-RPC over the guarded mixFetch. Reads time out after 60 s. `send` is never
  aborted: it stops waiting and the request runs on (mix-fetch's README: an aborted request "runs to
  completion" inside the tunnel anyway); before exit the agent waits up to 120 s for sends in flight.
  Circuit breaker: trips on 3 consecutive transport failures or a price move above 5% between reads,
  and stays open for the run.
- `src/agent/journal.js` + `src/chain/payout.js`: the idempotent sender.
  1. nonce (pending count, never below what the journal already used), gas price (capped), gas estimate +20%;
  2. sign locally (legacy, EIP-155 chain id 97); `txHash = keccak256(raw)` before anything is sent;
  3. **write-ahead**: the hash-chained journal (`state/journal-bsc-testnet.jsonl`) records the signed raw tx;
  4. `eth_sendRawTransaction`; on no answer, a transport error or an unclear RPC error, look up the
     receipt, the hash, then the nonce **before** anything else; rebroadcast only the same raw bytes;
     "already known" = accepted; nonce used by another tx = failed (never re-signed); a definitive node
     rejection (e.g. insufficient funds) = failed, not retried;
  5. poll the receipt every 3 s for up to 180 s; if the node forgets the tx, resend the same bytes; with no
     receipt in time it stays **pending** in the journal, and the next run finishes it before signing anything new.
- `src/agent/run.js` (`npm run agent`, `npm run agent:dry`): guard must be enforcing; tunnel; exit IP via
  ipify over the mixnet; chain id check; Chainlink feed check (`description()` = "BNB / USD", decimals 8);
  journal recovery; plan; WBNB contract check (code, name, symbol, decimals); one budget check for the
  whole plan; then each payout re-reads the price (staleness + breaker) and must confirm before the next.
  WBNB payout = `deposit()` of the shortfall (1:1 wrap, no swap) then `transfer()`. `--mainnet` is refused.
  Dry run signs and hashes, journals and sends nothing.
- Outputs: `report/agent-run.json` (this run), `report/payouts.json` (every payout in the journal, explorer
  links, journal root), `ledger/agent.jsonl` (guard decisions), `npm run agent:flows` →
  `report/observed-flows-agent.json` (undeclared-flow count for the agent run).
- Tests (`test/payout.test.js`, `test/policy.test.js`, `test/agent-run.test.js`) on an in-memory chain:
  write-ahead order; send that never answers but landed (no rebroadcast); transport drop (same bytes
  resent, after a lookup); already known; nonce taken by another tx; node rejection (no retry); "nonce too
  low" for our own mined tx; revert; receipt timeout left pending; crash after journaling (recovery sends
  exactly those bytes, or nothing if it landed); lagging-backend nonce; gas cap; estimateGas retry; breaker
  trips; the real CLI end to end under the enforcing guard with the tunnel module swapped for the fake:
  4 payouts + 1 wrap, re-run pays nobody, dry run, insufficient balance, price jump trips the breaker,
  mainnet refused, refuses to run unguarded, private key never printed.

### Verified facts (Phase 3)
- WBNB on BSC testnet `0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd`: Chainlink CCIP directory (BSC testnet,
  fee token WBNB). On-chain 2026-12-17: name "Wrapped BNB", symbol "WBNB", decimals 18, code present with
  `deposit()` and `transfer()`. The agent re-checks it on every run that pays WBNB.
- BNB/USD testnet feed answered 434.70455426 USD, 10 s old, on 2026-12-17; gas price 0.1 gwei.
- mix-fetch 3.1.2 forwards only `method`, `headers`, `body` and `redirect` (README and `dist/request.js`),
  so `redirect: 'error'` on RPC posts is honoured.

### Acceptance: PASSED (developer's Windows machine, Node v24.14.1, 2026-12-17 14:46 UTC)
`npm run agent:dry`: tunnel 10727.1 ms, exit 185.100.86.122, every check passed, 4 payouts signed and
hashed, nothing sent, nothing journaled. `npm run agent`: tunnel 10420.7 ms, exit 89.145.161.207,
price $434.70455426 (feed age 706 s, limit 3600 s), balance 0.1 tBNB, budget 0.00637613570078956 tBNB.

| Payout | Amount | Tx | Block |
|---|---|---|---|
| BNB $0.50 → 0x4B7d…EE73 | 0.001150206491052647 BNB | [0x86d19eba…](https://testnet.bscscan.com/tx/0x86d19eba3cc7305df8a041f02c5ebb38664683ec67195003329ae4b5baf8943d) | 149020602 |
| BNB $0.75 → 0xa981…078D | 0.001725309736578971 BNB | [0x2c8a8972…](https://testnet.bscscan.com/tx/0x2c8a8972323618a256f4baa4f31393c7a47fffb2a28b359f0b9e22edab5a035a) | 149020643 |
| BNB $1.00 → 0x2399…8f42 | 0.002300412982105295 BNB | [0x51261680…](https://testnet.bscscan.com/tx/0x51261680211ca5f4123b55fdaba79adb3cefd6af5115b6bed0704d5171dbe7a0) | 149020702 |
| wrap (deposit) | 0.001150206491052647 BNB → WBNB | [0x58c4cf5c…](https://testnet.bscscan.com/tx/0x58c4cf5cd157d5045c99def445445f13a23ff66cbd61e3ea7cff09ea644ed296) | 149020719 |
| WBNB $0.50 → 0x1eE9…5898 | 0.001150206491052647 WBNB | [0xc69225cd…](https://testnet.bscscan.com/tx/0xc69225cd5895eaafc84783911738d1ef88f2dc588a264b88717a46fd16510301) | 149020743 |

Each hash was printed by the agent before it was sent, and every transaction confirmed after one broadcast.

```
npm run agent:flows
ledger ledger/agent.jsonl: 57 entries, verified=true, root 4d0f7aa572643eb0c6214053405d1fd279f46dd4a520c67929dc0f07627aaf5f
    42x  MIXNET             mixfetch  https://bsc-testnet-dataseed.bnbchain.org:443  -> bsc-testnet-rpc
     1x  MIXNET             mixfetch  https://api.ipify.org:443                      -> echo-ipify
     7x  CLEARNET_EXCEPTION fetch     https://validator.nymtech.net:443              -> nym-api
     3x  CLEARNET_EXCEPTION dns       dns://validator.nymtech.net:53                 -> nym-api-dns
     2x  CLEARNET_EXCEPTION websocket wss://gateway7.petroff-staking.space:9001      -> nym-gateway
     2x  CLEARNET_EXCEPTION dns       dns://gateway7.petroff-staking.space:53        -> nym-gateway-dns
undeclared flows: 0

npm run verify-ledger
OK   ledger\agent-dry.jsonl: 43 entries, root 72751da36429414c38e1c679595baa892767f8bb37a9c9d60b999d4d12a5d6a4
OK   ledger\agent.jsonl: 57 entries, root 4d0f7aa572643eb0c6214053405d1fd279f46dd4a520c67929dc0f07627aaf5f
OK   ledger\leaks.jsonl: 33 entries, root fcf13409b1273b91679ff7940a2457d673b6a06ca86eeb7a0e9bdd49252aa229
OK   ledger\observe.jsonl: 23 entries, root 916e7f738c148cb4b8357cccd226e964fa29a2df1cd55bdf059fb0ebdcea63cf
OK   state\journal-bsc-testnet.jsonl: 15 entries, root 197864c0695d49579c56de93a87ff0b4df9f1e90775bbb43c61da7bcea860307
```
Independent on-chain check from the cloud container, reading BSC testnet directly: all 5 receipts have
status 1. Senders, recipients and values (the transfer amount in the calldata for WBNB) match the journal
exactly. Payee 4 holds 1150206491052647 WBNB wei. No home IP appears in `report/`, `ledger/` or `state/`.

### Open issue found in this phase (fixed, needs a re-run on Windows)
`npm test` on Windows failed 15 tests: the test harness passed absolute paths (`C:\...`) to `--import`,
and Node reads those as a URL with scheme `c:`. The harness now passes `file://` URLs (`REGISTER_URL`),
and `npm test` only picks up `test/**/*.test.js` (helpers and fixtures are no longer counted as test files,
so the total is 70). This was a test-harness bug only: `--import ./src/guard/register.js` in the npm
scripts is relative, which is why the real runs worked. 70/70 pass on Linux; still to confirm on Windows.

## Phase 2: Enforce mode, request discipline, bypass suite

### Built
- Enforce is the default mode. DENY throws `GuardError` (`code: 'ERIPYU_DENIED'`) naming the layer,
  destination, flow and a fix. A declared mixnet destination called with plain `fetch` is rerouted
  through mixFetch. Clearnet exceptions are reserved to `@nymproject/mix-tunnel` by caller check.
- Discipline: http/ws denied; identity tokens (credential query params, long opaque path segments,
  authorization / x-api-key / cookie / api-key / x-auth-token headers, URL userinfo) denied unless the
  flow is `identityLinked: true` with a justification; reasons never contain the token value. Every
  mixnet request carries one User-Agent: mix-fetch's own default, so Ripyu looks like any mix-fetch client.
- Inbound: `net.Server#listen` allowed on loopback only (`patches/listen.js`).
- `src/canary/leaks.js` (`npm run leaks`, `npm run leaks:control`): the 13 required attempts, 3 extras
  (app code using the Nym bootstrap exception, http2.connect, listening on all interfaces) and, with the
  guard on, positive checks over a real tunnel (plain fetch to the RPC is rerouted and returns chainId
  97; mixFetch reaches the exit). An attempt counts only if it was blocked AND a DENY entry was written
  during it. Echoed IPs are masked (rule 6, salted).
- Leak targets: `icanhazip.com` (undeclared IP echo; chosen as a test target, its behaviour is shown by
  the control run itself), `1.1.1.1:443` and `:53`, `bscscan.com` (DNS), `wss://norway2.nymgateway.com:9001/`
  (a server observed accepting WebSockets in this project's dry run; the BNB docs list no public wss endpoint).
- ethers 6.17.0 (bypass tests only). The second ethers copy is a real second module instance: the suite
  copies `node_modules/ethers` to `.cache/ethers-dup/` (gitignored) and imports it from there.
- `ws` overridden to 8.23.3: ethers 6.17.0 pins ws 8.21.0, which has a high-severity DoS advisory
  (GHSA-37g9-w4hg-h9qr). Ripyu opens no ethers WebSocket, but the override costs nothing. `npm audit`: 0.

### Cloud-container run (enforce, `--no-tunnel`): every attempt stops before the network
```
 1. BLOCKED  fetch() to an undeclared host
 2. BLOCKED  fetch() over plaintext http://
 3. BLOCKED  https.get() directly
 4. BLOCKED  net.connect() to 1.1.1.1:443
 5. BLOCKED  tls.connect() directly
 6. BLOCKED  dns.lookup('bscscan.com')
 7. BLOCKED  raw UDP DNS query (dgram) to 1.1.1.1:53
 8. BLOCKED  WebSocket to an undeclared host
 9. BLOCKED  ethers FetchRequest with its own getUrlFunc (Nym-documented bypass)   [https layer: declared mixnet host reached outside mixFetch]
10. BLOCKED  a second copy of ethers making an RPC call                            [same]
11. BLOCKED  child process running curl
12. BLOCKED  keyed RPC URL to a declared host (identity-linked)                     [even on the app's own mixnet path]
13. BLOCKED  fetch() from inside a worker thread                                    [DENY written by the worker thread]
14-16 extras: caller check, http2.connect, listen on all interfaces: BLOCKED
blocked and logged: 13/13 (extras 3/3); ledger verified=true
```

### Acceptance: PASSED (developer's Windows machine, Node v24.14.1, 2026-12-17)
| # | Attempt | Guard ON (`npm run leaks`) | Guard OFF (`npm run leaks:control`) |
|---|---|---|---|
| 1 | fetch() to an undeclared host | BLOCKED | LEAKED: echo saw `102.89.x.x` |
| 2 | fetch() over http:// | BLOCKED | LEAKED: `102.89.x.x` |
| 3 | https.get() | BLOCKED | LEAKED: `102.89.x.x` |
| 4 | net.connect 1.1.1.1:443 | BLOCKED | LEAKED: connected |
| 5 | tls.connect | BLOCKED | LEAKED: TLSv1.3 |
| 6 | dns.lookup('bscscan.com') | BLOCKED | LEAKED: 172.67.72.93 |
| 7 | raw UDP DNS to 1.1.1.1:53 | BLOCKED | LEAKED: 77-byte reply, 3 answers |
| 8 | WebSocket to an undeclared host | BLOCKED | LEAKED: opened |
| 9 | ethers own getUrlFunc | BLOCKED | LEAKED: block 149017869 over clearnet |
| 10 | second ethers copy | BLOCKED | LEAKED: block 149017870 over clearnet |
| 11 | curl child process | BLOCKED | LEAKED: `102.89.x.x` |
| 12 | keyed RPC URL | BLOCKED | LEAKED: HTTP 404 (the key reached the RPC) |
| 13 | fetch() in a worker | BLOCKED | LEAKED: `102.89.x.x` |
| 14 | extra: app code using the Nym API exception | BLOCKED | FAILED: no response within 20000 ms |
| 15 | extra: http2.connect | BLOCKED | LEAKED: connected |
| 16 | extra: listen on all interfaces | BLOCKED | SKIPPED (would really open a port) |

- Guard ON: **13/13 blocked and logged** (extras 3/3); `ledger/leaks.jsonl` verifies, 33 entries, root
  `fcf13409b1273b91679ff7940a2457d673b6a06ca86eeb7a0e9bdd49252aa229`.
- Positive checks over the tunnel (setup 10979.4 ms): plain `fetch` to the BSC RPC was rerouted
  (ledger: `fetch MIXNET … rerouted through mixFetch`, then `mixfetch MIXNET`) and returned chainId 97;
  mixFetch exit IP `185.243.217.221`.
- Guard OFF: **13/13 leaked**. Echoed IPs masked with the salted commitment (prefix `7ff94e0130d28b9a…`).
- Extra 14 timed out with the guard off (`https://validator.nymtech.net/api/` gave no response in 20 s):
  reported as FAILED, not counted. It is not one of the 13 required attempts.
- `.gitattributes` keeps `*.jsonl` and `*.json` at LF on Windows checkouts (git warned it would convert
  them). The chain hashes canonical JSON, not raw lines, so the CRLF copies still verified.

## Phase 1: Ledger, manifest compiler, guard in observe mode

### Built
- `src/guard/ledger.js`: SHA-256 hash-chained JSONL, synchronous append under a lock file (several
  processes and worker threads share one chain), `verifyLedger()`. Never stores paths, queries or headers.
- `src/guard/compile.js`: rejects wildcard/pattern hosts, http/ws, clearnet exceptions or identity-linked
  flows without a justification (≥20 chars), duplicate ids, duplicate destinations per route and profile.
  Output is deep-frozen. Optional `match.caller` (npm package that alone may use a clearnet exception)
  and `profiles` (agent, report, leaks, dashboard).
- `src/guard/decide.js` (pure) + `discipline.js` (TLS-only, identity tokens, one generic User-Agent).
- `src/guard/patches/`: fetch, WebSocket, http/https/http2, net (Socket#connect: every JS TCP socket),
  tls, dns (+promises, Resolver), dgram, child_process (all 7 functions), worker_threads, and an
  independent `net.client.socket` diagnostics observer that flags sockets which skipped the guard.
- `src/mixnet/tunnel.js` (setup deadline, guarded `mixFetch`), `src/chain/clients.js` (viem over
  mixFetch, 60 s timeout), `src/chain/price.js` (Chainlink feed check + staleness).
- Scripts: `npm run init-env`, `npm run observe`, `npm run observed-flows`, `npm run verify-ledger`, `npm test`.

### Verified facts (Phase 1)
- Chainlink BNB/USD, BSC testnet: proxy `0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526` from docs.chain.link
  (network "BNB Chain Testnet", heartbeat 3600 s); on-chain `description()` = "BNB / USD", `decimals()` = 8.
  (Mainnet BNB/USD per the same directory: `0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE`; not yet checked on-chain.)
- viem 2.58.14 (pinned): `bscTestnet.id` = 97.
- tBNB faucets: per docs.bnbchain.org/bnb-smart-chain/developers/faucet/.

### Node.js behaviour the guard had to handle (found by tests)
1. **Named ESM imports of built-ins are snapshots.** `import { connect } from 'node:net'` kept the
   unpatched function until `module.syncBuiltinESMExports()` was called after patching. Now tested for
   net, tls, https, dns, dns/promises, dgram, child_process and `require()`.
2. **`--import` preloads do not run in `eval` workers.** The Worker patch puts a synchronous `require()`
   of register.js in front of eval code (needs `require(esm)`, so engines is now `>=22.12`). File workers
   get `--import` added even when the caller passes `execArgv: []`.
3. **undici connects synchronously inside `fetch()`.** A blanket "already decided" counter therefore hid
   every lower-layer check under a fetch. Replaced by exact coverage: a lower layer skips only when a
   higher layer already decided the same host and port. DNS lookups are always checked and logged.
4. Dry run in the cloud container (observe mode): the Nym API fetch and the gateway WebSocket both
   passed the mix-tunnel caller check, and `preferredGateway` pinned the WebSocket to
   `gateway7.petroff-staking.space`. The container's local proxy hop showed up as an undeclared
   `net` flow, as it should.

### Acceptance: PASSED (developer's Windows machine, Node v24.14.1, `npm run observe`, 2026-12-17 14:12 UTC)
Re-verified in the cloud container from the pushed files:
```
OK   ledger/observe.jsonl: 23 entries, root 916e7f738c148cb4b8357cccd226e964fa29a2df1cd55bdf059fb0ebdcea63cf
     8x  MIXNET             mixfetch  https://bsc-testnet-dataseed.bnbchain.org:443        -> bsc-testnet-rpc
     1x  MIXNET             mixfetch  https://api.ipify.org:443                            -> echo-ipify
     7x  CLEARNET_EXCEPTION fetch     https://validator.nymtech.net:443                    -> nym-api
     3x  CLEARNET_EXCEPTION dns       dns://validator.nymtech.net:53                       -> nym-api-dns
     2x  CLEARNET_EXCEPTION websocket wss://gateway7.petroff-staking.space:9001            -> nym-gateway
     2x  CLEARNET_EXCEPTION dns       dns://gateway7.petroff-staking.space:53              -> nym-gateway-dns
undeclared flows: 0
```
- All 6 manifest flows observed, nothing else. The 4 bootstrap exceptions all passed the mix-tunnel
  caller check. No bypass detected by the diagnostics observer. 0 DENY decisions.
- Run: setup 12889.3 ms with the pinned gateway; exit IP `185.186.77.249` (a different IPR from Phase 0);
  chainId 97; feed "BNB / USD", 8 decimals, $437.45039991, 787 s old; gas price 0.1 gwei.
- Testnet agent address `0xA3612eBEC79B6a3F4920F1BacAa2E2E1e9919853`: balance 0, nonce 0 (needs tBNB for Phase 3).
- undici connects synchronously inside fetch, so tls/net are covered by the fetch/WebSocket decision;
  DNS is logged separately (3 lookups for 7 Nym API fetches: connections are reused).

## Phase 0: Spike

### PASSED (2026-12-17, developer's Windows machine, Node v24.14.1, `npm run spike`)
| Step | Result |
|---|---|
| direct echo | 776.8 ms, `102.89.x.x` (masked) |
| `setupMixTunnel()` | 16334.7 ms, state `ready` (IPR connect alone 3.89 s) |
| second `setupMixTunnel()` | **rejects**: `tunnel already initialised; setupMixTunnel can only be called once per WASM module instance` (docs right, typings wrong) |
| mixnet echo | 6072.6 ms, exit IP `57.129.184.50`, differs from direct: **true** |
| mixnet `eth_chainId` | 7961.9 ms, `0x61` = **97** |
| mixnet `eth_blockNumber` | 789.3 ms, then 648.9 ms |
| direct `eth_chainId` / `eth_blockNumber` | 1456.2 ms / 249.5 ms |

- Entry gateway `EvZ7Ud7Q…` at `wss://gateway7.petroff-staking.space:9001/`; IPR `HEpAyUwq…` v1.46.0, auto-discovered from 644 candidates.
- Clearnet sockets seen during the tunnel's life: `validator.nymtech.net:443` (×4) and the gateway on `:9001` (×2) only.
  No direct socket to `api.ipify.org` or the BSC RPC while the mixnet steps ran. These are the bootstrap
  flows Phase 1 will declare.
- The first requests after setup are slow (6–8 s), then ~650–790 ms: Phase 4 warmups matter.
- Mixnet runs need the developer's machine; the cloud container cannot reach gateways (below).

### Earlier attempt in the cloud container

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
