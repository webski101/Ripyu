// Mainnet path: flag rules, the spend cap, and the real CLIs (payout agent and identity) run against an
// in-memory BSC mainnet (chain id 56, mainnet addresses) under the enforcing guard. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { selectNetwork, SpendCap, NetworkFlagError, MAX_SPEND_USD_LIMIT } from '../src/agent/network.js';
import { validatePolicy } from '../src/agent/policy.js';
import { BSC_MAINNET, BSC_TESTNET } from '../src/config.js';
import { readLedger, verifyLedger } from '../src/guard/ledger.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = generatePrivateKey();
const TESTNET_KEY = generatePrivateKey();
const P1 = privateKeyToAccount(generatePrivateKey()).address;
const P2 = privateKeyToAccount(generatePrivateKey()).address;
const POLICY = { network: 'bsc-mainnet', dailyCapUsd: 0.5, maxPriceAgeSec: 60, maxPriceMovePct: 2, maxConsecutiveRpcFailures: 3, maxGasPriceGwei: 0.5, allowlist: [P1, P2] };
const PAYEES = [{ label: 'p1', address: P1, usd: 0.1, maxUsd: 0.25 }, { label: 'p2', address: P2, usd: 0.1, maxUsd: 0.25, token: 'WBNB' }];

function setup() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ripyu-mainnet-'));
  fs.writeFileSync(path.join(cwd, 'ripyu.policy.mainnet.json'), JSON.stringify(POLICY));
  fs.writeFileSync(path.join(cwd, 'payees.mainnet.json'), JSON.stringify(PAYEES));
  fs.copyFileSync(path.join(ROOT, 'ripyu.identity.json'), path.join(cwd, 'ripyu.identity.json'));
  return cwd;
}

function run(script, cwd, args, env = {}) {
  const r = spawnSync(process.execPath, [
    '--import', pathToFileURL(path.join(ROOT, 'src/guard/register.js')).href,
    '--import', pathToFileURL(path.join(ROOT, 'test/fixtures/tunnel-hook.js')).href,
    path.join(ROOT, script),
    '--ripyu-guard=enforce', '--ripyu-profile=agent', `--ripyu-ledger=${path.join(cwd, 'ledger/run.jsonl')}`,
    `--ripyu-manifest=${path.join(ROOT, 'ripyu.flows.json')}`,
    ...args,
  ], { cwd, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, RIPYU_FAKE_NET: 'mainnet', PRIVATE_KEY_MAINNET: KEY, PRIVATE_KEY_TESTNET: TESTNET_KEY, ...env } });
  const out = `${r.stdout}\n${r.stderr}`;
  assert.ok(!out.includes(KEY.slice(2)) && !out.includes(TESTNET_KEY.slice(2)), 'a private key was printed');
  return { ...r, out };
}
const agent = (cwd, args, env) => run('src/agent/run.js', cwd, args, env);
const identity = (cwd, args, env) => run('src/agent/identity.js', cwd, args, env);
const MAINNET = ['--mainnet', '--confirm-mainnet'];

test('flags: testnet by default; mainnet only with --mainnet, --confirm-mainnet and a cap up to the limit', () => {
  assert.equal(selectNetwork([]).net, BSC_TESTNET);
  assert.equal(selectNetwork(['--dry-run']).keyVar, 'PRIVATE_KEY_TESTNET');
  const m = selectNetwork(['--mainnet', '--confirm-mainnet', '--max-spend-usd=1.5']);
  assert.deepEqual([m.net, m.chain.id, m.maxSpendUsd, m.keyVar, m.journalFile], [BSC_MAINNET, 56, 1.5, 'PRIVATE_KEY_MAINNET', 'state/journal-bsc-mainnet.jsonl']);
  const refused = [
    ['--mainnet'],
    ['--mainnet', '--confirm-mainnet'],
    ['--mainnet', '--max-spend-usd=1'],
    ['--confirm-mainnet'],
    ['--max-spend-usd=1'],
    ['--mainnet', '--confirm-mainnet', '--max-spend-usd=0'],
    ['--mainnet', '--confirm-mainnet', '--max-spend-usd=-1'],
    ['--mainnet', '--confirm-mainnet', '--max-spend-usd=1e3'],
    ['--mainnet', '--confirm-mainnet', '--max-spend-usd=abc'],
    ['--mainnet', '--confirm-mainnet', `--max-spend-usd=${MAX_SPEND_USD_LIMIT + 0.01}`],
  ];
  for (const a of refused) assert.throws(() => selectNetwork(a), NetworkFlagError, a.join(' '));
});

test('spend cap: exact integer math; a reservation over the cap throws and reserves nothing', () => {
  const cap = new SpendCap(1, 500_00000000n, 8); // $1 at $500/BNB = 0.002 BNB
  assert.equal(cap.capWei, 2_000_000_000_000_000n);
  cap.reserve(1_500_000_000_000_000n, 'a');
  assert.throws(() => cap.reserve(600_000_000_000_000n, 'b'), /spend cap: b needs \$0\.3000; already reserved \$0\.7500 of the \$1 cap/);
  assert.equal(cap.spentWei, 1_500_000_000_000_000n);
  cap.reserve(500_000_000_000_000n, 'c'); // exactly to the cap is allowed
  assert.deepEqual(cap.summary(), { maxSpendUsd: 1, capWei: '2000000000000000', reservedWei: '2000000000000000', reservedUsd: 1 });
});

test('policy: the network must match the run; mainnet allows the feed\'s measured age, not more', () => {
  assert.ok(validatePolicy(POLICY, BSC_MAINNET.feeds.bnbUsd, 'bsc-mainnet'));
  assert.throws(() => validatePolicy(POLICY, BSC_MAINNET.feeds.bnbUsd, 'bsc-testnet'), /network must be "bsc-testnet"/);
  assert.throws(() => validatePolicy({ ...POLICY, network: 'bsc-testnet' }, BSC_MAINNET.feeds.bnbUsd, 'bsc-mainnet'), /network must be "bsc-mainnet"/);
  assert.throws(() => validatePolicy({ ...POLICY, maxPriceAgeSec: 61 }, BSC_MAINNET.feeds.bnbUsd, 'bsc-mainnet'), /allowed age 60 s/);
});

test('CLIs refuse incomplete mainnet flags, a cap over the limit, and a missing mainnet key, before any network', () => {
  for (const script of ['src/agent/run.js', 'src/agent/identity.js']) {
    for (const [args, msg] of [
      [['--mainnet'], /needs --confirm-mainnet and --max-spend-usd/],
      [['--mainnet', '--confirm-mainnet'], /needs --max-spend-usd/],
      [['--confirm-mainnet'], /without --mainnet/],
      [[...MAINNET, '--max-spend-usd=50'], /at most 10/],
    ]) {
      const r = run(script, setup(), args);
      assert.equal(r.status, 2, `${script} ${args.join(' ')}\n${r.out}`);
      assert.match(r.out, msg);
      assert.doesNotMatch(r.out, /tunnel\.setup/);
    }
    const r = run(script, setup(), [...MAINNET, '--max-spend-usd=1'], { PRIVATE_KEY_MAINNET: '' });
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /PRIVATE_KEY_MAINNET is missing/);
  }
});

test('mainnet payouts: a cap below the worst case stops the run before anything is signed', () => {
  const cwd = setup();
  const r = agent(cwd, [...MAINNET, '--max-spend-usd=0.25']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /\[ok\] {3}rpc\.eth_chainId \{"chainId":56\}/);
  assert.match(r.out, /spend cap: this plan could cost up to \$0\.26\d+ .* above --max-spend-usd=0\.25\. Nothing was sent\./);
  assert.ok(!fs.existsSync(path.join(cwd, 'state/journal-bsc-mainnet.jsonl')), 'nothing journaled');
});

test('mainnet payouts: pays both payees under the cap, on chain 56, with mainnet files and links', () => {
  const cwd = setup();
  const r = agent(cwd, [...MAINNET, '--max-spend-usd=1']);
  assert.equal(r.status, 0, r.out);
  const payouts = JSON.parse(fs.readFileSync(path.join(cwd, 'report/payouts-mainnet.json'), 'utf8'));
  assert.deepEqual([payouts.network, payouts.chainId, payouts.confirmed, payouts.wraps.length], ['bsc-mainnet', 56, 2, 1]);
  assert.equal(payouts.journal.file, 'state/journal-bsc-mainnet.jsonl');
  assert.ok(payouts.journal.verified);
  for (const p of payouts.payouts) assert.match(p.explorerUrl, /^https:\/\/bscscan\.com\/tx\/0x[0-9a-f]{64}$/);
  const report = JSON.parse(fs.readFileSync(path.join(cwd, 'report/agent-run-mainnet.json'), 'utf8'));
  assert.equal(report.network, 'bsc-mainnet');
  assert.equal(report.maxSpendUsd, 1);
  assert.ok(report.spendCap.reservedUsd > 0.2 && report.spendCap.reservedUsd <= 1, JSON.stringify(report.spendCap));
  assert.equal(report.decisions.DENY, 0);
  const signed = readLedger(path.join(cwd, 'state/journal-bsc-mainnet.jsonl')).filter((e) => e.event === 'signed');
  assert.equal(signed.length, 3); // BNB payout, wrap, WBNB transfer
  assert.ok(signed.every((e) => e.chainId === 56));
  assert.ok(!fs.existsSync(path.join(cwd, 'state/journal-bsc-testnet.jsonl')), 'testnet journal untouched');
  assert.ok(verifyLedger(path.join(cwd, 'state/journal-bsc-mainnet.jsonl')).ok);
});

test('mainnet dry run: signs on chain 56, sends and journals nothing', () => {
  const cwd = setup();
  const r = agent(cwd, [...MAINNET, '--max-spend-usd=1', '--dry-run']);
  assert.equal(r.status, 0, r.out);
  assert.ok(!fs.existsSync(path.join(cwd, 'state/journal-bsc-mainnet.jsonl')));
  const report = JSON.parse(fs.readFileSync(path.join(cwd, 'report/agent-run-mainnet-dry.json'), 'utf8'));
  assert.ok(report.payouts.flatMap((p) => p.txs).every((t) => t.status === 'dry-run'));
});

test('mainnet identity: a cap below one transaction\'s worst-case gas refuses register() before signing', () => {
  const cwd = setup();
  const r = identity(cwd, [...MAINNET, '--max-spend-usd=0.5']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /\[FAIL\] budget\.check: Error: spend cap: register\(\) needs \$0\.54/);
  assert.ok(!fs.existsSync(path.join(cwd, 'state/journal-bsc-mainnet.jsonl')));
});

test('mainnet identity: registers in the mainnet registry and sets the URI, under the cap', () => {
  const cwd = setup();
  const r = identity(cwd, [...MAINNET, '--max-spend-usd=2']);
  assert.equal(r.status, 0, r.out);
  const rep = JSON.parse(fs.readFileSync(path.join(cwd, 'report/identity-mainnet.json'), 'utf8'));
  assert.equal(rep.agentRegistry, `eip155:56:${BSC_MAINNET.identityRegistry.address}`);
  assert.equal(rep.onChain.tokenURIMatches, true);
  assert.ok(rep.history.every((t) => t.explorerUrl.startsWith('https://bscscan.com/tx/')));
  assert.ok(rep.spendCap.reservedUsd > 1 && rep.spendCap.reservedUsd <= 2, JSON.stringify(rep.spendCap));
  assert.equal(rep.file.registrations[0].agentRegistry, `eip155:56:${BSC_MAINNET.identityRegistry.address}`);
  // A re-run reuses the journaled agentId and never calls register() again. (The in-memory registry does
  // not survive the process, so the ownership check then fails; on a real chain it passes.)
  const again = identity(cwd, [...MAINNET, '--max-spend-usd=2']);
  assert.match(again.out, /identity\.owner/);
  assert.doesNotMatch(again.out, /register\(\) (confirmed|signed)/);
  assert.equal(readLedger(path.join(cwd, 'state/journal-bsc-mainnet.jsonl')).filter((e) => e.event === 'signed').length, 2);
});
