# X launch thread

Posted from the project's own account, in the project's voice. Attach `ripyu-teaser-x.mp4` (1:31) to the
first post, then pin it. Every post is under 280 characters as X counts them (a link counts as 23).
Figures come from `report/report.json` and the mainnet run files.

**1/** (258 characters) — attach the video
```
Ripyu is live on BNB Chain mainnet.

A payout agent where every network request goes through the Nym mixnet. The RPC node sees a Nym exit, never your IP.

A fail-closed guard blocks anything that tries to skip the mixnet: 13 of 13 bypass attempts stopped.

🧵
```

**2/** (205 characters)
```
The problem: every payout asks an RPC node for the price, the nonce and the gas, then broadcasts.

That node logs your wallet next to your IP address. One log is enough to tie a treasury to someone's home.
```

**3/** (231 characters)
```
Ripyu sends all of it through Nym: price reads, balances, nonces, gas, broadcasts. Cover traffic and Poisson sending stay on.

Your ISP sees encrypted packets to a Nym gateway. Nothing about BNB Chain. The RPC node sees a Nym exit.
```

**4/** (265 characters)
```
Privacy that depends on every library behaving is fragile.

Ripyu's guard checks every socket, DNS lookup, UDP packet, worker and child process against a declared list.

We tried 13 ways to leak around the mixnet. Guard on: all 13 blocked. Guard off: all 13 leaked.
```

**5/** (227 characters)
```
On BSC mainnet, through the mixnet:
• a BNB payout
• a WBNB payout
• an ERC-8004 agent identity, #425261

Every payout runs under a spend cap, and every transaction is journaled before broadcast, so a crash can never pay twice.
```

**6/** (209 characters)
```
Don't trust us, verify:
• every network decision goes into a SHA-256 hash-chained ledger
• CI re-checks every chain on every push
• `npm run verify:onchain` reads the results straight from BSC

No keys needed.
```

**7/** (157 characters)
```
What Ripyu doesn't hide: amounts and addresses on-chain. That's a shielded pool's job.

What privacy costs: about 3x latency on reads. Measured, not rounded.
```

**8/** (133 characters)
```
Open source, MIT.

Code: https://github.com/webski101/Ripyu
Site: https://webski101.github.io/Ripyu/

Built for the BNB Chain Privacy Hackathon, Nym track.
```

Before posting, tag the official Nym, BNB Chain and HackQuest accounts and add the hackathon's hashtag,
as given on the hackathon page. They are not filled in here because the handles have not been checked.
