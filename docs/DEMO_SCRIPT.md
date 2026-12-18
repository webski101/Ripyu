# Demo video

## The rendered video (2:55, 1080p30)

The demo video was rendered from an HTML composition frame by frame, with on-screen captions, an AI
narration and an original synthesized soundtrack. The music dips under the voice.

The narration was made with the open-source Kokoro text-to-speech model (Apache-2.0), run locally through
`kokoro-onnx` 0.6.1 with the `af_heart` voice:
- `kokoro-v1.0.onnx`, SHA-256 `beb0d1848dee9a49da392cc3df26958d46cfa35d321edf434f52949153f0df3a`;
- `voices-v1.0.bin`, SHA-256 `bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d`.

Some words are respelled in the spoken text so they are pronounced right ("Rip-yoo", "Nim", "B N B",
"E R C eighty oh four"). Every line ends before its caption does. There is also a 1:31 cut for X, since standard X accounts allow at most
2:20 of video. Nothing on screen is mocked. Where each scene comes from:

| Time | Scene | Source |
|---|---|---|
| 0:00 | Title | – |
| 0:07 | The problem | A diagram. The RPC log is labelled "illustration" and shows no real IP. |
| 0:23 | How it works | A diagram; the exit IP shown is the real one from the mainnet payout run (132.243.172.123). |
| 0:41 | The guard, live | The bypass suite, run live with the guard enforcing on 2026-12-18 at 19:57 UTC: 13/13 blocked, plus 3 extra attempts blocked, ledger verified. The guard-off control (13/13 leaked) comes from `report/report.json` (2026-12-17). |
| 1:11 | Payouts on BSC mainnet | The console output of the real mainnet payout run (2026-12-18 08:33 UTC), replayed line by line and labelled as a replay. |
| 1:47 | Check it on-chain | `npm run verify:onchain`, run live on 2026-12-18 at 20:00 UTC: 5/5 transactions succeeded, and the owner of #425261 matches. |
| 2:04 | Agent identity | `report/identity-mainnet.json`, checked on-chain in the previous scene. |
| 2:17 | Evidence | A screenshot of the live website, the latency figures from `report/report.json`, and the Verify workflow (run 50376041785, Node 22 and 24). |
| 2:36 | What it does not hide | `docs/THREAT_MODEL.md` |
| 2:47 | Close | Links |

### Voice-over lines

The narration follows the captions. To replace the AI voice with your own, read each line when its caption
appears:

| From | Line |
|---|---|
| 0:02 | A BNB Chain payout agent that never shows its network identity. |
| 0:07 | Every payout starts with network requests: the price, the nonce, the gas, the broadcast. |
| 0:15 | The RPC node that answers sees your wallet and your IP address together. One log ties the treasury to your home. |
| 0:23 | Ripyu sends every one of those requests through the Nym mixnet, with cover traffic and Poisson sending on. |
| 0:31 | No hop sees both who you are and what you do. The RPC node only ever sees a Nym exit. |
| 0:41 | Privacy that depends on every library behaving is fragile. So a guard inside the process checks every connection. |
| 0:52 | We attack it ourselves: 13 ways code can leak around the mixnet. Run live, all 13 are blocked and logged to a hash-chained ledger. |
| 1:02 | With the guard off, all 13 leak, which proves each attack is real. |
| 1:11 | This is the real payout run on BNB Chain mainnet, replayed from its console output. Mainnet needs three flags and a spend cap. |
| 1:23 | It checks its exit IP, verifies the Chainlink BNB/USD feed, refuses stale prices, and checks the worst case against the cap. |
| 1:35 | Then it pays in BNB and WBNB. Each transaction is journaled before broadcast, so a crash can never pay twice. |
| 1:47 | Don't take our word for it: anyone can read the result straight from the chain. |
| 1:56 | Five mainnet transactions, all successful. No keys needed to check. |
| 2:04 | The agent has an ERC-8004 identity on BSC mainnet, #425261, and it registered that identity through the mixnet too. |
| 2:17 | npm run report writes the routing report from the ledgers. The cost of privacy is measured, not rounded: about 3× on reads. |
| 2:26 | And on every push, GitHub re-verifies every hash chain and rebuilds the report from the committed evidence. |
| 2:36 | What Ripyu does not hide: amounts and addresses on-chain. That is a shielded pool's job. Ripyu hides who is talking, and from where. |
| 2:48 | Open source. Live on BSC mainnet. Every number in this video comes from a real run. |

## Recording your own instead

**The story:** Amara runs operations for a small DAO and pays contributors in BNB from her laptop.
Every payout asks a public RPC node for the price, the nonce and the gas. That node logs her home IP
next to the treasury wallet. Ripyu sends every one of those requests through the Nym mixnet, and
refuses any request that tries to go around it.

Everything shown is real:
- Mainnet transactions, agent identity #425261 and exit IPs come from the committed run files.
- Numbers come from `report/report.json`.
- Nothing is mocked. Where a step is slow (the tunnel takes 10–31 s to open), cut the wait in editing
  and say so on screen. Don't speed up a counter or a timer.

## Before recording

- [ ] Run `npm test` (expect 104/104), then close the terminal history so no `.env` content or key is
      ever on screen.
- [ ] Never open `.env` on camera. Never run `leaks:control` on camera: it shows echo services your
      real IP (masked in output, but there is no reason to film it).
- [ ] Hide browser bookmarks, other tabs and the taskbar clock if you prefer.
- [ ] Open these tabs in advance:
  1. https://webski101.github.io/Ripyu/
  2. The BNB payout: https://bscscan.com/tx/0x9ee1fb530c90ff990a16e210e1b8197253b7d348771350c93be5ccdf9150d0ee
  3. The WBNB payout: https://bscscan.com/tx/0xa2903fe6b8713a601a7494477cfcade28b4d95f1621a1fd19af4e140c170da33
  4. The identity registration: https://bscscan.com/tx/0x6761e30d3ff3b3eb6e2746eee81648c6726b53892306c1323c3b75358de409bf
  5. `docs/ROUTING_REPORT.md` on GitHub
- [ ] In PowerShell, start in the project folder, with each command on its own line:
  ```
  cd C:\Users\USER\Ripyu
  npm run dashboard
  ```

## Script

| Time | On screen | Voice-over |
|---|---|---|
| 0:00–0:20 | Website hero: the route diagram. | "Every crypto payment starts with a network request. The RPC node that answers it sees your wallet and your IP address together. For a DAO treasurer paying contributors from home, that's her street address tied to the treasury, logged every week." |
| 0:20–0:40 | Scroll to "How it works". | "Ripyu is a BNB Chain payout agent. Every request it makes goes through the Nym mixnet: the price read, the nonce, the gas and the broadcast. A guard inside the process blocks any request that tries to skip the mixnet, and every decision goes into a hash-chained ledger." |
| 0:40–1:10 | Dashboard → **Run the bypass suite**. Cut the tunnel wait. End on "13 of 13 blocked". | "Privacy that depends on every library behaving is fragile. So we attack it ourselves: 13 ways code can leak around the mixnet. Raw sockets, DNS, UDP, a child process running curl, and the one Nym's own docs warn about: ethers with its own transport. With the guard on, all 13 are blocked and logged. With it off, all 13 leak. That proves the attacks are real." |
| 1:10–1:40 | Terminal: `npm.cmd run agent:mainnet:dry -- --confirm-mainnet --max-spend-usd=1`. Show the exit IP line, chain 56, the price and its age, and the worst case against the cap. | "This is a dry run on BNB Chain mainnet. Mainnet needs three flags and a spend cap. The agent opens the tunnel and checks which exit IP the world sees. That's a Nym exit, not my IP. It reads the Chainlink BNB/USD price through the mixnet, refuses it if it's stale, and checks the worst case cost against the cap before signing anything." |
| 1:40–2:05 | BscScan tabs 2 and 3. Point at the status, block and value. | "And this is the real run: a BNB payout and a WBNB payout on mainnet, both sent through the mixnet. Each transaction is written to a journal before it's broadcast, so a crash can never cause a double payment." |
| 2:05–2:20 | BscScan tab 4. | "The agent also has an on-chain ERC-8004 identity, agent number 425261, and it registered that identity through the mixnet too." |
| 2:20–2:40 | `docs/ROUTING_REPORT.md`: the checks table, then the latency table. | "`npm run report` writes the routing report from the ledgers. Every flow is declared, and 0 are undeclared across 10 application ledgers. It shows the IP two echo services see with and without the mixnet, and the cost: about three to three and a half times the latency on reads. Measured, not rounded." |
| 2:40–2:55 | Website, the "What it hides" table. | "What it doesn't hide: amounts and addresses on-chain. That's a shielded pool's job. Ripyu hides who's talking, and where from. Open source, MIT, live on mainnet. Links below." |

## Lines to keep exact

| Claim | Exact figure | Where it comes from |
|---|---|---|
| Bypass suite | 13/13 blocked with the guard on; 13/13 leaked with it off | `report/report.json` → `bypass` |
| Undeclared flows | 0 across 10 application ledgers | `report/report.json` → `checks` |
| Read latency (p50) | ×3.00 to ×3.53 | `report/report.json` → `latency` |
| Tunnel setup | 10–31 s (10316.6 ms on the payout run, 31352.6 ms on the identity run) | `report/agent-run-mainnet.json`, `report/identity-mainnet.json` |
| Payout run exit IP | 132.243.172.123 | `report/agent-run-mainnet.json` |
| Agent identity | #425261 on BSC mainnet | `report/identity-mainnet.json` |

The dry-run exit IP on camera will be a new one. That's expected: say "a Nym exit" rather than reading
out a number from an earlier run.
