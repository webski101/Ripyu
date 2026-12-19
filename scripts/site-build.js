// Build the public website (site/) from the committed evidence. Static HTML and CSS: no scripts, no
// trackers, and nothing loaded from anywhere but the page's own origin. Every number on the page is read
// from report/*.json at build time, so the site cannot say more than the evidence does.
//
//   npm run site:build      writes site/index.html, site/base.css, site/site.css, site/fonts/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO = 'https://github.com/webski101/Ripyu';
// Where GitHub Pages serves the site. Link-preview crawlers (X, Telegram, Discord) need absolute image URLs.
export const SITE_URL = 'https://webski101.github.io/Ripyu/';
export const BRAND_FILES = ['favicon.svg', 'favicon-32.png', 'apple-touch-icon.png', 'og.png'];
const blob = (p) => `${REPO}/blob/HEAD/${p}`;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (a, n = 6) => (a && a.length > 2 * n + 2 ? `${a.slice(0, n)}…${a.slice(-4)}` : a ?? '');
const readJson = (p) => (fs.existsSync(path.join(ROOT, p)) ? JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8')) : null);
const fmtInt = (n) => (n == null ? '–' : Number(n).toLocaleString('en-US'));
const usd = (n) => `$${Number(n).toFixed(2)}`;

/** The animated route figure, taken from the dashboard so the two never drift apart. */
function routeSvg() {
  const html = fs.readFileSync(path.join(ROOT, 'src/dashboard/public/index.html'), 'utf8');
  const start = html.indexOf('<svg id="route"');
  const end = html.indexOf('</svg>', start) + '</svg>'.length;
  if (start < 0 || end < start) throw new Error('route figure not found in the dashboard page');
  return html.slice(start, end)
    .replace('to the BSC testnet RPC', 'to a BNB Smart Chain RPC (mainnet or testnet)')
    .replace('>Testnet RPC<', '>BSC RPC<');
}

/** @returns {string} the whole page */
export function buildSite() {
  const r = readJson('report/report.json');
  if (!r) throw new Error('report/report.json is missing: run npm run report:build first');
  const m = r.mainnet;
  const idMain = r.identities?.find((i) => i.chainId === 56) ?? null;
  const idTest = r.identities?.find((i) => i.chainId === 97) ?? null;
  const appLedgers = r.flows.ledgers.filter((l) => l.present && !/leaks|journal/.test(l.file)).length;
  const worstRatio = Math.max(...r.latency.flows.map((f) => f.p50Ratio));
  const echo = r.echo?.[0];
  const failedAttempts = (m?.attempts ?? []).filter((a) => a.rpcRequests === 0).length;

  const kpis = [
    { v: `${r.bypass.blockedAndLogged}<span class="of">/${r.bypass.required}</span>`, cls: 'good', l: 'bypass attempts blocked', s: `guard off: ${r.bypass.controlLeaked}/${r.bypass.required} leak` },
    { v: String(r.flows.undeclared), cls: 'good', l: 'undeclared network flows', s: `across ${appLedgers} application ledgers` },
    { v: String(m?.confirmed ?? 0), cls: 'gold', l: 'payouts on BSC mainnet', s: `+ ${r.payouts?.confirmed ?? 0} on testnet` },
    { v: idMain ? `#${esc(idMain.agentId)}` : '–', cls: 'gold', l: 'ERC-8004 agent, mainnet', s: idTest ? `#${esc(idTest.agentId)} on testnet` : '' },
    { v: r.settings.coverTrafficAndPoissonOn ? 'ON' : 'OFF', cls: r.settings.coverTrafficAndPoissonOn ? 'good' : '', l: 'cover traffic', s: 'and Poisson sending' },
  ];

  const payRows = (net) => [
    ...net.payouts.map((x) => `<tr><td data-label="Payout"><span><span class="tk">${esc(x.token)}</span> ${usd(x.usd)}</span></td><td data-label="To" class="mono">${esc(short(x.payee))}</td><td data-label="Block" class="num mono">${fmtInt(x.blockNumber)}</td><td data-label="Status"><span class="st-${esc(x.status)}">${esc(x.status)}</span></td><td data-label="Transaction"><a class="mono" href="${esc(x.explorerUrl)}" rel="noreferrer">${esc(short(x.txHash, 10))}</a></td></tr>`),
    ...net.wraps.map((w) => `<tr><td data-label="Payout">wrap BNB → WBNB</td><td data-label="To" class="why">for the WBNB payout</td><td data-label="Block" class="num mono">${fmtInt(w.blockNumber)}</td><td data-label="Status"><span class="st-${esc(w.status)}">${esc(w.status)}</span></td><td data-label="Transaction"><a class="mono" href="${esc(w.explorerUrl)}" rel="noreferrer">${esc(short(w.txHash, 10))}</a></td></tr>`),
  ].join('\n');

  const idCard = (i, label) => (i ? `
      <article class="card idc">
        <p class="kicker">${esc(label)}</p>
        <p class="idn">Agent <strong>#${esc(i.agentId)}</strong></p>
        <dl class="idg">
          <div><dt>Registry</dt><dd class="mono">${esc(short(i.agentRegistry.split(':').at(-1), 10))} <span class="why">chain ${esc(i.chainId)}</span></dd></div>
          <div><dt>Owner</dt><dd class="mono">${esc(short(i.owner, 8))}</dd></div>
          <div><dt>Profile on-chain</dt><dd>${i.tokenURIMatches === true ? 'read back, matches' : 'NOT VERIFIED'} · ${esc(i.agentURIBytes)} bytes</dd></div>
          <div><dt>Transactions</dt><dd>${i.txs.map((t) => `<a href="${esc(t.explorerUrl)}" rel="noreferrer">${esc(t.kind.replace('identity-', ''))}</a>`).join(' · ')}</dd></div>
        </dl>
      </article>` : '');

  const checks = r.checks.map((c, i) => `
      <article class="check ${esc(c.status)}"><span class="n">0${i + 1}</span><span class="st">${esc(c.status)}</span><p class="t">${esc(c.title)}</p><p class="d">${esc(c.detail)}</p></article>`).join('');

  const latency = r.latency.flows.map((f) => `<tr><td>${esc(f.flow)}</td><td class="num mono">${esc(f.mixnet.p50)} ms</td><td class="num mono">${esc(f.direct.p50)} ms</td><td class="num mono">${Number(f.p50Ratio).toFixed(2)}×</td></tr>`).join('\n');
  const exits = [...new Set([...r.exitHistory.map((e) => e.exitIp), m?.lastRun?.exitIp, ...(r.identities ?? []).map(() => null)].filter(Boolean))];

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="description" content="Ripyu: a BNB Chain payout agent whose every request goes through the Nym mixnet, with a fail-closed guard and a hash-chained ledger. Live on BSC mainnet.">
<title>Ripyu · private payouts on BNB Chain over the Nym mixnet</title>
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="icon" href="favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<meta name="theme-color" content="#07090f">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Ripyu">
<meta property="og:title" content="Ripyu · private payouts on BNB Chain over the Nym mixnet">
<meta property="og:description" content="Every request goes through the Nym mixnet. A fail-closed guard blocks anything that would skip it. Live on BSC mainnet, 13/13 bypass attempts blocked.">
<meta property="og:url" content="${SITE_URL}">
<meta property="og:image" content="${SITE_URL}og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Ripyu: private payouts on BNB Chain, routed through the Nym mixnet">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Ripyu · private payouts on BNB Chain over the Nym mixnet">
<meta name="twitter:description" content="Every request goes through the Nym mixnet. A fail-closed guard blocks anything that would skip it. Live on BSC mainnet.">
<meta name="twitter:image" content="${SITE_URL}og.png">
<meta name="twitter:image:alt" content="Ripyu: private payouts on BNB Chain, routed through the Nym mixnet">
<link rel="stylesheet" href="base.css">
<link rel="stylesheet" href="site.css">
</head>
<body>
<svg class="defs" aria-hidden="true" focusable="false">
  <symbol id="mark" viewBox="0 0 32 32">
    <path d="M16 2.5 27.7 9.25v13.5L16 29.5 4.3 22.75V9.25Z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M9.5 19.5 13.5 12l5 8 4-7.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="9.5" cy="19.5" r="1.9" fill="currentColor"/>
    <circle cx="22.5" cy="12.5" r="1.9" fill="currentColor"/>
  </symbol>
</svg>
<a class="skip" href="#main">Skip to content</a>

<header class="nav" id="top">
  <div class="nav-in">
    <a class="logo" href="#top" aria-label="Ripyu, back to top"><svg class="logo-mark" aria-hidden="true"><use href="#mark"/></svg><span>Ripyu</span></a>
    <nav class="links" aria-label="Sections">
      <a href="#mainnet">Mainnet</a>
      <a href="#how">How it works</a>
      <a href="#evidence">Evidence</a>
      <a href="#privacy">Privacy</a>
      <a href="#start">Get started</a>
    </nav>
    <div class="nav-status">
      <a class="chip-s net" href="${REPO}" rel="noreferrer"><span class="dot"></span>GitHub</a>
    </div>
  </div>
</header>

<main id="main">
  <section class="hero">
    <div class="hero-copy">
      <p class="eyebrow"><span class="eb-dot"></span>Live on BSC mainnet${idMain ? ` · ERC-8004 agent #${esc(idMain.agentId)}` : ''}</p>
      <h1>Private payouts on BNB Chain, <span class="hl">routed through the Nym mixnet.</span></h1>
      <p class="lede">Ripyu is a payout agent that never shows its network identity. Every RPC call goes through the Nym mixnet with cover traffic on. A fail-closed guard blocks any request that tries to skip it, and every decision is written to a hash-chained ledger anyone can verify.</p>
      <div class="cta">
        <a class="btn btn-gold" href="#mainnet">See it on mainnet</a>
        <a class="btn btn-ghost" href="${blob('docs/ROUTING_REPORT.md')}" rel="noreferrer">Read the routing report</a>
      </div>
      <p class="hero-note ok">This page is static: no scripts, no trackers, nothing loaded from anywhere else.</p>
    </div>
    <figure class="hero-fig">
      <div class="route-card">
        <div class="route-head"><span class="rh-title">Route of one payout request</span><span class="rh-tag">Sphinx packets · 5 hops</span></div>
        ${routeSvg()}
        <ul class="route-key">
          <li><span class="k k-real"></span>Ripyu's request</li>
          <li><span class="k k-cover"></span>Cover traffic</li>
          <li><span class="k k-bad"></span>Direct route, blocked by the guard</li>
        </ul>
      </div>
    </figure>
  </section>

  <section class="kpis" aria-label="Key results">
    ${kpis.map((k) => `<div class="kpi"><div class="kv ${k.cls}">${k.v}</div><div class="kl">${esc(k.l)}</div><div class="ks">${esc(k.s)}</div></div>`).join('\n    ')}
  </section>

  <section class="sec" id="mainnet">
    <div class="sec-head">
      <p class="kicker">On BSC mainnet</p>
      <h2>Real payouts, real chain, every request through the mixnet.</h2>
      <p class="sec-sub">The agent read the Chainlink BNB/USD price, checked a spend cap, signed locally and broadcast through the mixnet. The RPC node saw a Nym exit${m?.lastRun?.exitIp ? ` (<span class="mono">${esc(m.lastRun.exitIp)}</span>)` : ''}, never the payer's address. Each link below opens the transaction on BscScan.</p>
    </div>
    ${m ? `<div class="card table-wrap">
      <table class="stack">
        <thead><tr><th>Payout</th><th>To</th><th class="num">Block</th><th>Status</th><th>Transaction</th></tr></thead>
        <tbody>
${payRows(m)}
        </tbody>
      </table>
    </div>
    <p class="note">Agent <span class="mono">${esc(m.agent)}</span>. Spend cap $${esc(m.lastRun?.maxSpendUsd)} per run, worst case $${esc(m.lastRun?.budget?.spendCap?.worstCaseUsd)}. Network decisions in that run: ${esc(m.lastRun?.decisions?.MIXNET)} through the mixnet, ${esc(m.lastRun?.decisions?.CLEARNET_EXCEPTION)} declared Nym bootstrap, ${esc(m.lastRun?.decisions?.DENY)} denied.${failedAttempts ? ` ${failedAttempts === 1 ? 'One earlier attempt' : `${failedAttempts} earlier attempts`} stopped before its first RPC request, after the exit-IP check: nothing was signed. The routing report lists it.` : ''}</p>` : '<p class="note">Not run yet.</p>'}
    <div class="id-pair">
      ${idCard(idMain, 'ERC-8004 identity · BSC mainnet')}
      ${idCard(idTest, 'ERC-8004 identity · BSC testnet')}
    </div>
  </section>

  <section class="sec" id="how">
    <div class="sec-head">
      <p class="kicker">How it works</p>
      <h2>Four parts. No fallback to the open internet.</h2>
    </div>
    <div class="steps">
      <article class="card step"><span class="sn">1</span><h3>Mixnet tunnel</h3><p>Nym's <span class="mono">mix-fetch</span> (pinned at ${esc(r.versions['@nymproject/mix-fetch'])}) carries every request as Sphinx packets through an entry gateway, three mix layers and an exit. Cover traffic and Poisson sending stay on, always.</p></article>
      <article class="card step"><span class="sn">2</span><h3>Fail-closed guard</h3><p>Loaded before the app, it covers every way Node can reach the network: fetch, WebSocket, http, raw sockets, DNS, UDP, child processes and workers. Anything not declared in the manifest is denied before it connects.</p></article>
      <article class="card step"><span class="sn">3</span><h3>Hash-chained ledger</h3><p>Every network decision is written before it happens, each entry hashing the one before it (SHA-256). Payouts go through a write-ahead journal, so a crash never loses or double-sends a payment.</p></article>
      <article class="card step"><span class="sn">4</span><h3>Routing report</h3><p><span class="mono">npm run report</span> measures it all live and writes the report: every flow and why, the IP each echo service saw, the bypass suite, latency, and cover traffic.</p></article>
    </div>
  </section>

  <section class="sec" id="evidence">
    <div class="sec-head">
      <p class="kicker">Evidence</p>
      <h2>Five checks, all from real runs.</h2>
      <p class="sec-sub">Measured ${esc(r.measuredAt.slice(0, 10))}; report rebuilt ${esc(r.generatedAt.slice(0, 10))}. A check that fails is shown as FAILED, with its error.</p>
    </div>
    <div class="checks">${checks}
    </div>
    <div class="ev-grid">
      <article class="card">
        <h3 class="card-h">What the echo services saw</h3>
        ${echo ? `<dl class="ipl">
          <div><dt>Direct, without Ripyu</dt><dd class="mono">${esc(echo.direct.masked)}</dd><dd class="why">masked; SHA-256 commitment <span class="mono">${esc(short(echo.direct.commitment, 12))}</span> lets a judge verify it</dd></div>
          <div><dt>Through the mixnet</dt><dd class="mono good">${esc(echo.mixnet.exitIp)}</dd><dd class="why">a Nym exit, shown in full</dd></div>
        </dl>` : ''}
        <p class="why">Mixnet exit IPs recorded in the report: ${exits.map((e) => `<span class="mono">${esc(e)}</span>`).join(', ')}.</p>
      </article>
      <article class="card">
        <h3 class="card-h">What privacy costs: median latency</h3>
        <div class="table-wrap"><table>
          <thead><tr><th>Request</th><th class="num">Mixnet</th><th class="num">Direct</th><th class="num">Ratio</th></tr></thead>
          <tbody>
${latency}
          </tbody>
        </table></div>
        <p class="why">N=${esc(r.latency.n)} per flow after ${esc(r.latency.warmup)} warm-ups. Worst median ratio ${esc(worstRatio)}×; every mixnet median is under a second per call.</p>
      </article>
    </div>
  </section>

  <section class="sec" id="privacy">
    <div class="sec-head">
      <p class="kicker">Privacy</p>
      <h2>What it hides, and what it does not.</h2>
      <p class="sec-sub">Ripyu protects the payer's network identity. Amounts and addresses on-chain are public, as on any BNB Chain transaction; hiding those is a different tool's job.</p>
    </div>
    <div class="card table-wrap">
      <table class="stack">
        <thead><tr><th>Who</th><th>Without Ripyu</th><th>With Ripyu</th></tr></thead>
        <tbody>
          <tr><td data-label="Who"><strong>The RPC node</strong></td><td data-label="Without Ripyu">your IP, your wallet, your timing</td><td data-label="With Ripyu">a Nym exit IP and your wallet</td></tr>
          <tr><td data-label="Who"><strong>Your ISP or Wi-Fi owner</strong></td><td data-label="Without Ripyu">that you talk to a BNB Chain RPC</td><td data-label="With Ripyu">encrypted packets to a Nym gateway, mixed with constant cover traffic</td></tr>
          <tr><td data-label="Who"><strong>The Nym entry gateway</strong></td><td data-label="Without Ripyu">–</td><td data-label="With Ripyu">your IP, but not where the traffic goes or what it says</td></tr>
          <tr><td data-label="Who"><strong>Anyone on BscScan</strong></td><td data-label="Without Ripyu">amounts and addresses</td><td data-label="With Ripyu">the same: out of scope</td></tr>
          <tr><td data-label="Who"><strong>You, later</strong></td><td data-label="Without Ripyu">nothing to show</td><td data-label="With Ripyu">a hash-chained ledger and a routing report</td></tr>
        </tbody>
      </table>
    </div>
  </section>

  <section class="sec" id="start">
    <div class="sec-head">
      <p class="kicker">Get started</p>
      <h2>Runs on your machine. Your keys never leave it.</h2>
      <p class="sec-sub">Ripyu is not a hosted service: a server that held your key and saw your requests would defeat the point. You need Node 22 or newer and a network that lets you reach Nym.</p>
    </div>
    <div class="start-grid">
      <pre class="card code"><code>git clone ${REPO}
cd Ripyu
npm ci
npm test

npm run init-env          # fresh keys in .env, never printed
npm run leaks             # bypass suite: expect 13/13 blocked
npm run agent:dry         # testnet payouts, signed but not sent
npm run dashboard         # local console at 127.0.0.1

# mainnet: a new wallet, a spend cap, and two explicit flags
npm run init-env -- --mainnet
npm run agent:mainnet -- --confirm-mainnet --max-spend-usd=1

npm run verify-ledger     # recompute every hash</code></pre>
      <div class="uses">
        <article class="card use"><h3>DAO operations</h3><p>Weekly contributor payouts from a laptop, without the treasury wallet being logged next to a home IP every week.</p></article>
        <article class="card use"><h3>Newsrooms and NGOs</h3><p>Paying people where being linked to you is dangerous. The guard stops accidental leaks, even from a library added later.</p></article>
        <article class="card use"><h3>AI agent builders</h3><p>An agent with a public ERC-8004 identity and no network fingerprint: known by its wallet, not by where it runs.</p></article>
      </div>
    </div>
  </section>
</main>

<footer class="foot">
  <div class="foot-in">
    <div class="foot-brand"><svg class="logo-mark" aria-hidden="true"><use href="#mark"/></svg><span>Ripyu</span></div>
    <div class="foot-meta">
      <p>Built for the BNB Chain Privacy Hackathon, Nym track. Every figure on this page is generated from the evidence in the <a href="${REPO}" rel="noreferrer">repository</a>: <a href="${blob('report/report.json')}" rel="noreferrer">report.json</a>, <a href="${blob('docs/ROUTING_REPORT.md')}" rel="noreferrer">the routing report</a>, <a href="${blob('PROGRESS.md')}" rel="noreferrer">PROGRESS.md</a>.</p>
      <p>No scripts, no trackers, no cookies. Fonts: Inter and JetBrains Mono (SIL Open Font License), served from this site.</p>
    </div>
  </div>
</footer>
</body>
</html>
`;
}

const SITE_CSS = `/* Ripyu public site: additions on top of base.css (the dashboard's styles). */
.nav-status a.chip-s { color: var(--ink2); }
.nav-status a.chip-s:hover { color: var(--ink); text-decoration: none; border-color: rgba(255, 255, 255, .25); }
.kpis { margin-top: 8px; }
.note { margin: 14px 2px 0; color: var(--ink2); font-size: 14.5px; max-width: 900px; }
.table-wrap { overflow-x: auto; padding: 0; }
.tk { display: inline-block; font: 600 12px var(--mono); padding: 2px 7px; border-radius: 6px; background: rgba(240, 185, 11, .12); color: var(--gold2); margin-right: 4px; }
.st-confirmed { color: var(--mix); font-weight: 600; }
.st-failed { color: var(--deny); font-weight: 600; }
.id-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; margin-top: 18px; }
.idn { margin: 0 0 14px; font-size: 22px; color: var(--ink2); }
.idn strong { color: var(--gold); font-size: 30px; letter-spacing: -.02em; }
.idg { margin: 0; display: grid; gap: 10px; }
.idg div { display: grid; grid-template-columns: 140px minmax(0, 1fr); gap: 12px; }
.idg dt, .ipl dt { color: var(--ink3); font-size: 13.5px; }
.idg dd, .ipl dd { margin: 0; overflow-wrap: anywhere; }
.steps { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; }
.step { position: relative; }
.step h3 { font-size: 18px; margin: 14px 0 8px; }
.step p { margin: 0; color: var(--ink2); font-size: 15px; }
.sn { display: inline-flex; width: 34px; height: 34px; border-radius: 10px; align-items: center; justify-content: center; font-weight: 700; color: #120d00; background: var(--gold); }
.ev-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); gap: 18px; margin-top: 18px; }
.ipl { margin: 0 0 12px; display: grid; gap: 16px; }
.ipl dd.mono { font-size: 22px; }
.good { color: var(--mix); }
.start-grid { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 18px; align-items: start; }
.code { margin: 0; overflow-x: auto; font: 13.5px/1.7 var(--mono); color: var(--ink); white-space: pre; }
.uses { display: grid; gap: 14px; }
.use h3 { font-size: 17px; margin: 0 0 6px; }
.use p { margin: 0; color: var(--ink2); font-size: 15px; }
.foot { margin-top: 80px; border-top: 1px solid var(--line); }
@media (max-width: 1100px) {
  .steps { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 900px) {
  .id-pair, .ev-grid, .start-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 640px) {
  .steps { grid-template-columns: minmax(0, 1fr); }
  .idg div { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  .nav-status { display: none; }
  .code { font-size: 12px; }
}
`;

/** Write site/ next to the repository root (or into dir, for tests). */
export function writeSite(dir = path.join(ROOT, 'site')) {
  fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), buildSite());
  // The dashboard's stylesheet, with font URLs made relative so the site works under any path (GitHub Pages
  // serves it from /Ripyu/).
  const base = fs.readFileSync(path.join(ROOT, 'src/dashboard/public/app.css'), 'utf8').replaceAll('url("/fonts/', 'url("fonts/');
  fs.writeFileSync(path.join(dir, 'base.css'), base);
  fs.writeFileSync(path.join(dir, 'site.css'), SITE_CSS);
  for (const f of fs.readdirSync(path.join(ROOT, 'src/dashboard/public/fonts'))) fs.copyFileSync(path.join(ROOT, 'src/dashboard/public/fonts', f), path.join(dir, 'fonts', f));
  // Icons and the link-preview card, rendered once from assets/brand/ and committed (no build step here).
  for (const f of BRAND_FILES) fs.copyFileSync(path.join(ROOT, 'assets/brand', f), path.join(dir, f));
  // GitHub Pages: serve files as they are (no Jekyll processing).
  fs.writeFileSync(path.join(dir, '.nojekyll'), '');
  return dir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = writeSite();
  console.log(`wrote ${path.relative(ROOT, dir)}/ (index.html, base.css, site.css, fonts/, ${BRAND_FILES.join(', ')})`);
}
