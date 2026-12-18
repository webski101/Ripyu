// Phase 4, step 2: build docs/ROUTING_REPORT.md and report/report.json from the committed evidence.
// Offline: reads only files. Every number in the report comes from a file named next to it.
//
//   npm run report:build
//
// Exits 1 if a required check is FAILED or a required input is missing (the report is still written,
// with those sections marked FAILED or NOT MEASURED).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileManifest } from '../src/guard/compile.js';
import { readLedger, verifyLedger } from '../src/guard/ledger.js';

const ROOT = process.cwd();
const rel = (p) => path.relative(ROOT, p).replaceAll('\\', '/');
const readJson = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null);
const pkgVersion = (name) => readJson(path.join('node_modules', name, 'package.json'))?.version ?? 'not installed';
const esc = (s) => String(s ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
const code = (s) => `\`${s}\``;

export function percentile(sorted, q) {
  if (sorted.length === 0) return null;
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)]; // nearest rank
}

export function stats(samples) {
  const ok = samples.filter((s) => s.ok).map((s) => s.ms).sort((a, b) => a - b);
  const failed = samples.filter((s) => !s.ok);
  if (ok.length === 0) return { status: 'FAILED', n: samples.length, ok: 0, failed: failed.length, errors: [...new Set(failed.map((f) => f.error))] };
  return { status: failed.length ? 'PARTIAL' : 'OK', n: samples.length, ok: ok.length, failed: failed.length, p50: percentile(ok, 0.5), p95: percentile(ok, 0.95), min: ok[0], max: ok.at(-1), errors: [...new Set(failed.map((f) => f.error))] };
}

/** Count ledger entries by flow, and the entries that matched no declared flow. */
function ledgerSummary(file) {
  if (!fs.existsSync(file)) return { file: rel(file), present: false };
  const v = verifyLedger(file);
  const entries = readLedger(file);
  const byFlow = {};
  for (const e of entries) if (e.flowId) byFlow[e.flowId] = (byFlow[e.flowId] ?? 0) + 1;
  return {
    file: rel(file),
    present: true,
    verified: v.ok,
    entries: v.entries,
    rootHash: v.rootHash,
    // Guard ledgers count decisions; the payout journal counts its events (signed, broadcast, confirmed...).
    decisions: entries.reduce((a, e) => { const k = e.decision ?? e.event ?? 'other'; a[k] = (a[k] ?? 0) + 1; return a; }, {}),
    undeclared: entries.filter((e) => e.flowId === null).length,
    denied: entries.filter((e) => e.decision === 'DENY').length,
    byFlow,
  };
}

export function buildReport({ now = new Date() } = {}) {
  const manifest = JSON.parse(fs.readFileSync('ripyu.flows.json', 'utf8'));
  const compiled = compileManifest(manifest);
  const m = readJson('report/measurements.json');
  const leaks = readJson('report/leaks.json');
  const control = readJson('report/leaks-control.json');
  const payouts = readJson('report/payouts.json');
  const payoutsMainnet = readJson('report/payouts-mainnet.json');
  const runMainnet = readJson('report/agent-run-mainnet.json');
  const identities = [readJson('report/identity.json'), readJson('report/identity-mainnet.json')].filter(Boolean);
  // Every process that wrote to the mainnet payout ledger, and whether it reached the chain: a run that
  // stopped before its first RPC request is listed too, so a failed attempt is never hidden.
  const mainnetAttempts = (() => {
    const file = 'ledger/agent-mainnet.jsonl';
    if (!fs.existsSync(file)) return [];
    const byPid = new Map();
    for (const e of readLedger(file)) {
      const a = byPid.get(e.pid) ?? { pid: e.pid, startedAt: e.ts, rpcRequests: 0, echoAttempts: 0, deny: 0 };
      if (e.flowId === 'bsc-mainnet-rpc') a.rpcRequests += 1;
      if (e.flowId === 'echo-ipify') a.echoAttempts += 1;
      if (e.decision === 'DENY') a.deny += 1;
      byPid.set(e.pid, a);
    }
    return [...byPid.values()].sort((x, y) => x.startedAt.localeCompare(y.startedAt));
  })();
  const agentRun = readJson('report/agent-run.json');
  const agentDry = readJson('report/agent-run-dry.json');
  const observeRun = readJson('report/observe-run.json');
  const spike = readJson('report/phase0-spike.json');

  // Runs whose ledgers must contain no undeclared flow: real application runs, not the bypass suite.
  // Every ledger in ledger/ is an application run except the bypass suite's (leaks*), whose DENYs are deliberate.
  const ledgerFiles = fs.existsSync('ledger') ? fs.readdirSync('ledger').filter((f) => f.endsWith('.jsonl')).sort() : [];
  const appNames = ['agent.jsonl', 'agent-dry.jsonl', 'report.jsonl', 'observe.jsonl'];
  const appFiles = [...appNames.filter((f) => ledgerFiles.includes(f) || f === 'report.jsonl'), ...ledgerFiles.filter((f) => !appNames.includes(f) && !f.startsWith('leaks'))];
  const appLedgers = appFiles.map((f) => ledgerSummary(`ledger/${f}`));
  const allLedgers = [...appLedgers, ...ledgerFiles.filter((f) => f.startsWith('leaks')).map((f) => ledgerSummary(`ledger/${f}`)), ledgerSummary('state/journal-bsc-testnet.jsonl')];
  const presentApp = appLedgers.filter((l) => l.present);
  const undeclared = presentApp.reduce((s, l) => s + l.undeclared, 0);
  const appDenied = presentApp.reduce((s, l) => s + l.denied, 0);

  // ---- 1. flow inventory ----
  const inventory = compiled.flows.map((f) => ({
    id: f.id,
    destination: `${f.match.scheme}://${f.match.host}:${f.match.port}`,
    route: f.route === 'mixnet' ? 'mixnet' : 'clearnet',
    profiles: f.profiles,
    caller: f.match.caller ?? null,
    identityLinked: f.identityLinked,
    purpose: f.purpose,
    reason: f.route === 'mixnet' ? null : f.justification,
    observed: Object.fromEntries(presentApp.map((l) => [l.file, l.byFlow[f.id] ?? 0])),
  }));

  // ---- 2. IP echo ----
  const echo = m?.echo ?? null;
  const echoPass = echo ? echo.length >= 2 && echo.every((e) => e.check.status === 'PASSED') : false;
  const exitHistory = [
    spike && { run: 'Phase 0 spike', file: 'report/phase0-spike.json', exitIp: spike.steps?.['mixnet.echo']?.exitIp },
    observeRun && { run: 'Phase 1 observe', file: 'report/observe-run.json', exitIp: observeRun.steps?.['mixnet.echo.ipify']?.exitIp },
    leaks && { run: 'Phase 2 bypass suite', file: 'report/leaks.json', exitIp: leaks.positive?.['mixFetch reaches the mixnet exit']?.exitIp },
    agentDry && { run: 'Phase 3 agent dry run', file: 'report/agent-run-dry.json', exitIp: agentDry.steps?.find((s) => s.name === 'mixnet.exit-ip')?.exitIp },
    agentRun && { run: 'Phase 3 agent payout run', file: 'report/agent-run.json', exitIp: agentRun.steps?.find((s) => s.name === 'mixnet.exit-ip')?.exitIp },
    ...(echo ?? []).map((e) => ({ run: `Phase 4 report (${e.service})`, file: 'report/measurements.json', exitIp: e.mixnet?.exitIp })),
  ].filter((x) => x && x.exitIp);

  // ---- 3. bypass ----
  const bypass = leaks && {
    required: leaks.summary.required,
    blockedAndLogged: leaks.summary.blockedAndLogged,
    controlLeaked: control?.summary?.leaked ?? null,
    attempts: leaks.attempts.map((a) => {
      const c = control?.attempts?.find((x) => x.id === a.id);
      return { n: a.n, id: a.id, title: a.title, enforce: a.outcome, layer: a.ledger?.[0]?.layer ?? null, reason: a.ledger?.[0]?.reason ?? a.error?.message ?? null, control: c?.outcome ?? 'NOT RUN', controlEvidence: c?.evidence ?? (c?.error ? { error: c.error?.message ?? c.error } : null) };
    }),
    extras: leaks.extras.map((a) => {
      const c = control?.extras?.find((x) => x.id === a.id);
      return { n: a.n, id: a.id, title: a.title, enforce: a.outcome, reason: a.ledger?.[0]?.reason ?? null, control: c?.outcome ?? 'NOT RUN', controlNote: c?.error?.message ?? c?.error ?? c?.reason ?? null };
    }),
    positive: leaks.positive,
  };
  const bypassPass = !!bypass && bypass.blockedAndLogged === bypass.required && bypass.required >= 13 && bypass.controlLeaked === bypass.required;

  // ---- 4. latency ----
  const latency = m?.latency
    ? {
        n: m.latency.n,
        warmup: m.latency.warmup,
        method: m.latency.method,
        flows: m.latency.flows.map((f) => {
          const mix = stats(f.samples.mixnet);
          const dir = stats(f.samples.direct);
          const both = mix.status !== 'FAILED' && dir.status !== 'FAILED';
          return { flow: f.flow, mixnet: mix, direct: dir, p50OverheadMs: both ? Number((mix.p50 - dir.p50).toFixed(1)) : null, p50Ratio: both && dir.p50 > 0 ? Number((mix.p50 / dir.p50).toFixed(2)) : null };
        }),
      }
    : null;
  const latencyPass = !!latency && latency.flows.filter((f) => f.mixnet.status !== 'FAILED' && f.direct.status !== 'FAILED').length >= 3 && latency.n >= 20;
  const setupHistory = [
    spike && { run: 'Phase 0 spike', ms: spike.steps?.['tunnel.setup']?.ms },
    observeRun && { run: 'Phase 1 observe', ms: observeRun.steps?.['tunnel.setup']?.setupMs },
    leaks && { run: 'Phase 2 bypass suite', ms: leaks.positive?.tunnel?.setupMs },
    agentDry && { run: 'Phase 3 agent dry run', ms: agentDry.tunnel?.setupMs },
    agentRun && { run: 'Phase 3 agent payout run', ms: agentRun.tunnel?.setupMs },
    m && { run: 'Phase 4 report run', ms: m.tunnel?.ok ? m.tunnel.setupMs : null, failed: m.tunnel?.ok ? null : m.tunnel?.error },
  ].filter(Boolean);

  // ---- settings, versions ----
  const opts = m?.tunnel?.opts ?? agentRun?.tunnel?.opts ?? null;
  const coverOn = opts ? opts.disableCoverTraffic === false && opts.disablePoissonTraffic === false : null;
  const versions = {
    node: m?.node ?? agentRun?.node ?? null,
    nodeBuildingThisReport: process.version,
    '@nymproject/mix-fetch': pkgVersion('@nymproject/mix-fetch'),
    '@nymproject/mix-tunnel': pkgVersion('@nymproject/mix-tunnel'),
    viem: pkgVersion('viem'),
    ethers: pkgVersion('ethers'),
  };

  const checks = [
    { id: 'flows', title: 'Every outbound flow declared, mixnet or clearnet with a reason', status: presentApp.length && undeclared === 0 && appDenied === 0 && presentApp.every((l) => l.verified) ? 'PASSED' : 'FAILED', detail: `undeclared flows: ${undeclared} across ${presentApp.length} application ledgers; DENY in application runs: ${appDenied}` },
    { id: 'echo', title: 'Source IP seen by two echo services, with and without the mixnet', status: echo ? (echoPass ? 'PASSED' : 'FAILED') : 'NOT MEASURED', detail: echo ? echo.map((e) => `${e.service}: ${e.check.status}`).join('; ') : 'report/measurements.json missing' },
    { id: 'bypass', title: 'Accidental routing bypass is prevented and detected', status: bypass ? (bypassPass ? 'PASSED' : 'FAILED') : 'NOT MEASURED', detail: bypass ? `guard on: ${bypass.blockedAndLogged}/${bypass.required} blocked and logged; guard off (control): ${bypass.controlLeaked}/${bypass.required} leaked` : 'report/leaks.json missing' },
    { id: 'latency', title: 'Latency, at least 3 real flows, with and without the mixnet', status: latency ? (latencyPass ? 'PASSED' : 'FAILED') : 'NOT MEASURED', detail: latency ? `${latency.flows.length} flows, N=${latency.n} after ${latency.warmup} warmups` : 'report/measurements.json missing' },
    { id: 'cover', title: 'Cover traffic and Poisson sending on', status: coverOn === true ? 'PASSED' : coverOn === false ? 'FAILED' : 'NOT MEASURED', detail: opts ? `disableCoverTraffic=${opts.disableCoverTraffic}, disablePoissonTraffic=${opts.disablePoissonTraffic}` : 'no tunnel settings recorded' },
  ];

  const report = {
    kind: 'ripyu-routing-report',
    generatedAt: now.toISOString(),
    measuredAt: m?.startedAt ?? null,
    checks,
    flows: { undeclared, appDenied, inventory, ledgers: allLedgers },
    echo,
    exitHistory,
    bypass,
    latency,
    tunnelSetup: setupHistory,
    payouts: payouts ? { confirmed: payouts.confirmed, agent: payouts.agent, payouts: payouts.payouts, wraps: payouts.wraps, journal: payouts.journal } : null,
    mainnet: payoutsMainnet ? {
      confirmed: payoutsMainnet.confirmed, agent: payoutsMainnet.agent, payouts: payoutsMainnet.payouts, wraps: payoutsMainnet.wraps, journal: payoutsMainnet.journal,
      lastRun: runMainnet ? { startedAt: runMainnet.startedAt, exitIp: runMainnet.steps?.find((x) => x.name === 'mixnet.exit-ip')?.exitIp ?? null, maxSpendUsd: runMainnet.maxSpendUsd, budget: runMainnet.budget ?? null, spendCap: runMainnet.spendCap ?? null, decisions: runMainnet.decisions } : null,
      attempts: mainnetAttempts,
    } : null,
    identities: identities.map((i) => ({ network: i.network ?? 'bsc-testnet', chainId: i.chainId, agentId: i.agentId, agentRegistry: i.agentRegistry, owner: i.owner, tokenURIMatches: i.onChain?.tokenURIMatches ?? null, agentURIBytes: i.agentURIBytes ?? null, txs: i.history ?? [], decisions: i.decisions })),
    settings: { tunnel: opts, coverTrafficAndPoissonOn: coverOn, profile: m?.guard?.profile ?? null, addresses: m?.addresses ?? null, ipCommitment: m?.ipCommitment ?? null },
    versions,
  };
  return { report, markdown: renderMarkdown(report) };
}

const fmt = (v) => (v === null || v === undefined ? '–' : String(v));
const statCells = (s) => (s.status === 'FAILED' ? `**FAILED** (${s.failed}/${s.n}): ${esc(s.errors[0] ?? '')} | – | – | –` : `${s.p50} | ${s.p95} | ${s.min} | ${s.max}${s.failed ? ` (${s.failed} of ${s.n} FAILED)` : ''}`);

export function renderMarkdown(r) {
  const L = [];
  const p = (...lines) => L.push(...lines);
  p('# Ripyu routing report', '');
  p(`Generated ${r.generatedAt} by ${code('npm run report')}. Measurements taken ${r.measuredAt ?? '**NOT MEASURED**'}.`);
  p('Every number below is read from a committed file, named next to it. Nothing is rounded beyond the 0.1 ms the timer records; failed measurements are shown as FAILED with their error.', '');
  p('Ripyu is a BNB Chain payout agent. All of its traffic goes through the Nym mixnet (mix-fetch); a fail-closed guard', 'stops anything that tries to skip it, and writes every decision to a SHA-256 hash-chained ledger.', '');

  p('## Summary', '', '| Check | Status | Detail |', '|---|---|---|');
  for (const c of r.checks) p(`| ${c.title} | **${c.status}** | ${esc(c.detail)} |`);
  p('');

  // 1
  p('## 1. Every outbound flow', '');
  p(`Source: ${code('ripyu.flows.json')} (the manifest the guard enforces) and the ledgers of real runs. A destination that is not in the manifest is denied; a declared mixnet destination reached any way other than through mixFetch is denied as a bypass.`, '');
  p(`**undeclared flows: ${r.flows.undeclared}** across the application ledgers (${r.flows.ledgers.filter((l) => l.present && !/leaks|journal/.test(l.file)).map((l) => code(l.file)).join(', ')}). DENY decisions in application runs: ${r.flows.appDenied}.`, '');
  const ledgerCols = [...new Set(r.flows.inventory.flatMap((f) => Object.keys(f.observed)))];
  const short = (f) => f.replace('ledger/', '').replace('.jsonl', '');
  p(`| Flow | Destination | Route | Profiles | Seen (${ledgerCols.map(short).join(' / ')}) | Purpose, and the reason for any clearnet exception |`, '|---|---|---|---|---|---|');
  for (const f of r.flows.inventory) {
    const why = f.route === 'mixnet' ? esc(f.purpose) : `${esc(f.purpose)} **Why clearnet:** ${esc(f.reason)}${f.caller && !f.reason.includes(f.caller) ? ` Reserved to ${code(f.caller)} by caller check.` : ''}`;
    p(`| ${code(f.id)} | ${code(f.destination)} | **${f.route}** | ${f.profiles.join(', ')} | ${ledgerCols.map((c) => f.observed[c]).join(' / ')} | ${why} |`);
  }
  p('');
  p('Inside the tunnel (invisible to this machine\'s network, so not in the ledgers): the exit resolves names with DNS-over-HTTPS', '(mix-fetch defaults 9.9.9.9, 1.1.1.1, 8.8.8.8) and opens the TLS connection to the destination; the gateway sees only', 'Sphinx-encrypted packets and cover traffic. The clearnet exceptions are the Nym bootstrap (topology, gateway) and,', 'in the report profile only, the direct baseline this report needs.', '');
  p('| Ledger | Entries | Verified | Decisions (journal: events) | Root hash |', '|---|---|---|---|---|');
  for (const l of r.flows.ledgers) p(l.present ? `| ${code(l.file)} | ${l.entries} | ${l.verified ? 'yes' : '**NO**'} | ${esc(JSON.stringify(l.decisions))} | ${code(l.rootHash)} |` : `| ${code(l.file)} | – | not present | – | – |`);
  p('');

  // 2
  p('## 2. Source IP seen by echo services, with and without the mixnet', '');
  p(`Source: ${code('report/measurements.json')}. The direct IP is this machine's real IP: shown as its first two octets plus a salted SHA-256 commitment ${code('sha256(RIPYU_IP_SALT + "|" + ip)')}. A judge given the IP and salt can recompute it; an unsalted hash of a half-shown IPv4 address could be reversed in milliseconds. The mixnet exit IP is shown in full.`, '');
  if (!r.echo) p('**NOT MEASURED.**', '');
  else {
    p('| Echo service | Direct (no mixnet) | Through the mixnet | Check |', '|---|---|---|---|');
    for (const e of r.echo) {
      const d = e.direct.ok ? `${code(e.direct.masked)} commit ${code(e.direct.commitment)} (${e.direct.ms} ms)` : `**FAILED**: ${esc(e.direct.error)}`;
      const mm = e.mixnet.ok ? `${code(e.mixnet.exitIp ?? e.mixnet.masked)}${e.mixnet.equalsDirect ? ' (equals the direct IP, masked)' : ''} (${e.mixnet.ms} ms)` : `**FAILED**: ${esc(e.mixnet.error)}`;
      p(`| ${e.service} | ${d} | ${mm} | **${e.check.status}**: ${esc(e.check.reason)} |`);
    }
    const commits = r.echo.filter((e) => e.direct.ok).map((e) => e.direct.commitment);
    if (commits.length === 2) p('', `Both services saw the same direct IP: ${commits[0] === commits[1] ? 'yes' : 'no (different commitments)'}.`);
    p('');
  }
  if (r.exitHistory.length) {
    p('Mixnet exit IPs seen in every recorded run (a new exit is chosen per tunnel, so they differ between runs):', '', '| Run | Exit IP | Source |', '|---|---|---|');
    for (const x of r.exitHistory) p(`| ${x.run} | ${code(x.exitIp)} | ${code(x.file)} |`);
    p('');
  }

  // 3
  p('## 3. Preventing and detecting an accidental bypass', '');
  p('How: the guard (`src/guard/`) is preloaded with `node --import` and patches every way Node can reach the network: `fetch`, `WebSocket`, `http`/`https`/`http2`, `tls`, `net` (every TCP socket), `dns`, `dgram`, `child_process`, `worker_threads` (workers inherit the guard), and `net.Server#listen`. Each attempt is decided against the manifest and written to the ledger **before** it happens; in enforce mode a DENY throws. A second, independent detector subscribes to Node\'s `net.client.socket` diagnostics channel: any socket the guard did not approve is logged and destroyed. A manifest that does not compile stops the process (fail closed). Redirects are refused inside mixFetch, because the tunnel would otherwise follow them to a destination the guard never checked.', '');
  if (!r.bypass) p('**NOT MEASURED.**', '');
  else {
    p(`Source: ${code('report/leaks.json')} (guard on) and ${code('report/leaks-control.json')} (guard off, the control). An attempt counts as blocked only if it failed **and** a DENY entry was written during it.`, '');
    p(`**Guard on: ${r.bypass.blockedAndLogged}/${r.bypass.required} blocked and logged. Guard off: ${fmt(r.bypass.controlLeaked)}/${r.bypass.required} leaked**, which shows each attempt is a real path to the network.`, '');
    p('| # | Bypass attempt | Guard on | Layer | Guard\'s reason | Guard off |', '|---|---|---|---|---|---|');
    for (const a of r.bypass.attempts) p(`| ${a.n} | ${esc(a.title)} | **${a.enforce}** | ${fmt(a.layer)} | ${esc(a.reason)} | ${a.control}${a.controlEvidence?.echoedIp ? ` (echo saw ${esc(a.controlEvidence.echoedIp)})` : ''} |`);
    p('', 'Extra attempts:', '', '| # | Attempt | Guard on | Guard\'s reason | Guard off |', '|---|---|---|---|---|');
    for (const a of r.bypass.extras) p(`| ${a.n} | ${esc(a.title)} | **${a.enforce}** | ${esc(a.reason)} | ${a.control}${a.controlNote ? `: ${esc(a.controlNote)}` : ''} |`);
    p('');
    const pos = r.bypass.positive ?? {};
    const posRows = Object.entries(pos).filter(([k]) => k !== 'tunnel');
    if (posRows.length) {
      p('With the guard on, the allowed path still works (same run):', '');
      for (const [k, v] of posRows) p(`- ${k}: ${v.ok ? 'yes' : '**FAILED**'}${v.chainId ? ` (chain id ${v.chainId})` : ''}${v.exitIp ? ` (exit ${code(v.exitIp)})` : ''}`);
      p('');
    }
  }

  // 4
  p('## 4. Latency with and without the mixnet', '');
  if (!r.latency) p('**NOT MEASURED.**', '');
  else {
    p(`Source: ${code('report/measurements.json')} (every raw sample is there). N=${r.latency.n} per side after ${r.latency.warmup} discarded warmups; ${r.latency.method}. Percentiles are nearest-rank over successful samples. Times in ms, from request start to parsed JSON-RPC response. Mixnet reads use the agent's address; direct reads use a separate throwaway address, so the agent's address is never sent from this machine's own IP.`, '');
    p('| Flow | Mixnet p50 | p95 | min | max | Direct p50 | p95 | min | max | p50 overhead | p50 ratio |', '|---|---|---|---|---|---|---|---|---|---|---|');
    for (const f of r.latency.flows) p(`| ${esc(f.flow)} | ${statCells(f.mixnet)} | ${statCells(f.direct)} | ${f.p50OverheadMs === null ? '–' : `+${f.p50OverheadMs} ms`} | ${f.p50Ratio === null ? '–' : `${f.p50Ratio.toFixed(2)}×`} |`);
    p('');
  }
  p('Tunnel setup (once per process, before the first request; reported separately from per-request latency):', '', '| Run | Setup |', '|---|---|');
  for (const s of r.tunnelSetup) p(`| ${s.run} | ${s.ms ? `${s.ms} ms` : `**FAILED**${s.failed ? `: ${esc(s.failed)}` : ''}`} |`);
  p('');

  // 5
  p('## 5. End to end on BSC testnet', '');
  if (!r.payouts) p('**NOT RUN.**', '');
  else {
    p(`Source: ${code('report/payouts.json')} and the hash-chained payout journal ${code(r.payouts.journal.file)} (verified: ${r.payouts.journal.verified ? 'yes' : '**NO**'}). Every request of the payout run went through the mixnet (section 1, ${code('ledger/agent.jsonl')}). Prices from Chainlink BNB/USD read with ${code('eth_call')} over the mixnet; transactions signed locally, hash computed before the broadcast.`, '');
    p(`Agent ${code(r.payouts.agent)}: **${r.payouts.confirmed} payouts confirmed.**`, '', '| Payout | Status | Block | Transaction |', '|---|---|---|---|');
    for (const x of r.payouts.payouts) p(`| ${x.token} $${x.usd} → ${code(x.payee)} | ${x.status} | ${fmt(x.blockNumber)} | [${x.txHash.slice(0, 18)}…](${x.explorerUrl}) |`);
    for (const w of r.payouts.wraps) p(`| wrap BNB → WBNB (for the WBNB payout) | ${w.status} | ${fmt(w.blockNumber)} | [${w.txHash.slice(0, 18)}…](${w.explorerUrl}) |`);
    p('');
  }

  // 6
  p('## 6. End to end on BSC mainnet', '');
  if (!r.mainnet) p('**NOT RUN.**', '');
  else {
    const m = r.mainnet;
    p(`Source: ${code('report/payouts-mainnet.json')}, ${code('report/agent-run-mainnet.json')} and the hash-chained mainnet journal ${code(m.journal.file)} (verified: ${m.journal.verified ? 'yes' : '**NO**'}). Same agent code as section 5, run with ${code('--mainnet --confirm-mainnet --max-spend-usd=<n>')}: a separate key, journal and ledger, and a per-run spend cap counting value plus every transaction\'s gas at the policy\'s maximum gas price. Every request went through the mixnet (${code('ledger/agent-mainnet.jsonl')}, flow ${code('bsc-mainnet-rpc')}).`, '');
    if (m.lastRun) p(`Last run ${m.lastRun.startedAt}: mixnet exit ${code(m.lastRun.exitIp ?? 'unknown')}; cap $${m.lastRun.maxSpendUsd}, worst case $${m.lastRun.budget?.spendCap?.worstCaseUsd ?? '?'}; decisions ${esc(JSON.stringify(m.lastRun.decisions))}.`, '');
    p(`Agent ${code(m.agent)}: **${m.confirmed} payouts confirmed on chain 56.**`, '', '| Payout | Status | Block | Transaction |', '|---|---|---|---|');
    for (const x of m.payouts) p(`| ${x.token} $${x.usd} → ${code(x.payee)} | ${x.status} | ${fmt(x.blockNumber)} | [${x.txHash.slice(0, 18)}…](${x.explorerUrl}) |`);
    for (const w of m.wraps) p(`| wrap BNB → WBNB (for the WBNB payout) | ${w.status} | ${fmt(w.blockNumber)} | [${w.txHash.slice(0, 18)}…](${w.explorerUrl}) |`);
    p('');
    if (m.attempts.length) {
      p('Every mainnet payout attempt in the ledger (one row per process). A run that never reached the RPC stopped before anything could be signed:', '', '| Started | RPC requests | Exit-IP echo attempts | DENY | Outcome |', '|---|---|---|---|---|');
      for (const a of m.attempts) p(`| ${a.startedAt} | ${a.rpcRequests} | ${a.echoAttempts} | ${a.deny} | ${a.rpcRequests ? 'reached the chain' : '**FAILED** before the first RPC request (nothing signed or sent; its run file was overwritten by the next run, so the error text is not kept)'} |`);
      p('');
    }
  }

  // 7
  p('## 7. Agent identity (ERC-8004)', '');
  if (!r.identities.length) p('**NOT RUN.**', '');
  else {
    p(`Sources: ${code('report/identity.json')}, ${code('report/identity-mainnet.json')}. The agent registered itself in the official ERC-8004 Identity Registry, through the mixnet, with its whole registration file on-chain as a ${code('data:')} URI, then read it back.`, '', '| Network | agentId | Registry | Owner | tokenURI matches | Transactions |', '|---|---|---|---|---|---|');
    for (const i of r.identities) p(`| ${i.network} | **${i.agentId}** | ${code(i.agentRegistry)} | ${code(i.owner)} | ${i.tokenURIMatches === true ? 'yes' : '**NO**'} (${i.agentURIBytes} bytes) | ${i.txs.map((t) => `[${t.kind.replace('identity-', '')}](${t.explorerUrl})`).join(', ')} |`);
    p('');
  }

  // footer
  p('---', '', '### Reproduce', '');
  p('```', 'npm ci', 'npm run init-env          # creates .env: testnet key, baseline key, IP salt (never printed)', 'npm test', 'npm run leaks             # bypass suite, guard on', 'npm run leaks:control     # the same attempts, guard off', 'npm run agent             # payouts on BSC testnet (fund the printed address first)', 'npm run agent:flows', 'npm run identity          # ERC-8004 identity on BSC testnet', 'npm run init-env -- --mainnet', 'npm run agent:mainnet -- --confirm-mainnet --max-spend-usd=1', 'npm run identity:mainnet -- --confirm-mainnet --max-spend-usd=2', 'npm run report            # live measurements, then this file', 'npm run verify-ledger', '```', '');
  p('### Run facts', '');
  const v = r.versions;
  p(`- Generated: ${r.generatedAt}; measured: ${r.measuredAt ?? 'NOT MEASURED'}`);
  p(`- Node ${fmt(v.node)} (measuring machine); ${Object.entries(v).filter(([k]) => k.includes('/') || k === 'viem' || k === 'ethers').map(([k, x]) => `${code(k)} ${x}`).join(', ')} (exact pins, ${code('package-lock.json')})`);
  p(`- Cover traffic and Poisson sending: **${r.settings.coverTrafficAndPoissonOn === true ? 'ON' : r.settings.coverTrafficAndPoissonOn === false ? 'OFF' : 'not recorded'}** (${esc(JSON.stringify(r.settings.tunnel))})`);
  p(`- Guard profile for the measurements: ${fmt(r.settings.profile)}; IP commitment: ${!r.settings.ipCommitment ? 'not measured' : r.settings.ipCommitment.saltFromEnv ? 'salt from .env (RIPYU_IP_SALT)' : 'salt NOT from .env (ephemeral: the commitment cannot be verified later)'}`);
  p('- Ledger root hashes:');
  for (const l of r.flows.ledgers.filter((x) => x.present)) p(`  - ${code(l.file)}: ${code(l.rootHash)} (${l.entries} entries, verified: ${l.verified ? 'yes' : 'NO'})`);
  p('');
  return `${L.join('\n')}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { report, markdown } = buildReport();
  fs.mkdirSync('report', { recursive: true });
  fs.mkdirSync('docs', { recursive: true });
  fs.writeFileSync('report/report.json', `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync('docs/ROUTING_REPORT.md', markdown);
  for (const c of report.checks) console.log(`${c.status.padEnd(12)} ${c.title}: ${c.detail}`);
  console.log('\nwrote docs/ROUTING_REPORT.md and report/report.json');
  process.exit(report.checks.every((c) => c.status === 'PASSED') ? 0 : 1);
}
