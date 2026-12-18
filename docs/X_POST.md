# X post

Main post, 246 characters as X counts them (a link counts as 23). Attach the demo video or a
screenshot of the dashboard's "13 of 13 bypasses blocked".

```
Ripyu: a BNB Chain payout agent where every request goes through the Nym mixnet.

The RPC node sees a Nym exit, not your IP. A fail-closed guard blocked 13/13 bypass attempts. Live on BSC mainnet.

Code and routing report:
https://github.com/webski101/Ripyu
```

## Optional thread

Each reply is under 280 characters.

**2/**
```
Why: the RPC node answering your wallet's requests also sees your IP. Ripyu routes the price read, nonce, gas and broadcast through Nym, with cover traffic and Poisson sending on. The ISP sees only encrypted packets to a Nym gateway.
```

**3/**
```
Privacy that depends on every library behaving is fragile. Ripyu's guard checks every socket, DNS lookup, UDP packet, worker and child process against a declared manifest. 13 bypass attempts: blocked with the guard on, all leaked with it off.
```

**4/**
```
On mainnet: a BNB payout, a WBNB payout and an ERC-8004 agent identity (#425261), all sent through the mixnet, under a spend cap and a write-ahead journal. Cost, measured: reads take about 3-3.5x longer.
```

**5/**
```
Website: https://webski101.github.io/Ripyu/
Built for the BNB Chain Privacy Hackathon, Nym track.
```

Before posting, tag the official Nym, BNB Chain and HackQuest accounts and add the hackathon's
hashtag, as given on the hackathon page. They are not filled in here because we have not checked the
handles.
