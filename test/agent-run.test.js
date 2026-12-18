// Runs the real agent CLI (src/agent/run.js) under the enforcing guard, with the tunnel module
// replaced by an in-memory chain. No network is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generatePrivateKey } from 'viem/accounts';
import { verifyLedger, readLedger } from '../src/guard/ledger.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = generatePrivateKey();

function runAgent(cwd, extra = [], env = {}, mode = 'enforce') {
  const r = spawnSync(process.execPath, [
    '--import', pathToFileURL(path.join(ROOT, 'src/guard/register.js')).href,
    '--import', pathToFileURL(path.join(ROOT, 'test/fixtures/tunnel-hook.js')).href,
    path.join(ROOT, 'src/agent/run.js'),
    `--ripyu-guard=${mode}`, '--ripyu-profile=agent', `--ripyu-ledger=${path.join(cwd, 'ledger/agent.jsonl')}`,
    `--ripyu-manifest=${path.join(ROOT, 'ripyu.flows.json')}`,
    `--policy=${path.join(ROOT, 'ripyu.policy.json')}`, `--payees=${path.join(ROOT, 'payees.json')}`,
    ...extra,
  ], { cwd, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, PRIVATE_KEY_TESTNET: KEY, ...env } });
  return { ...r, out: `${r.stdout}\n${r.stderr}` };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ripyu-agent-'));

test('agent pays every payee once, writes reports, and a re-run pays nobody twice', () => {
  const cwd = tmp();
  const r = runAgent(cwd);
  assert.equal(r.status, 0, r.out);
  assert.ok(!r.out.includes(KEY.slice(2)), 'private key must never be printed');
  const payouts = JSON.parse(fs.readFileSync(path.join(cwd, 'report/payouts.json'), 'utf8'));
  assert.equal(payouts.confirmed, 4);
  assert.equal(payouts.wraps.length, 1);
  assert.ok(payouts.journal.verified);
  for (const p of payouts.payouts) assert.match(p.explorerUrl, /^https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}$/);
  const run = JSON.parse(fs.readFileSync(path.join(cwd, 'report/agent-run.json'), 'utf8'));
  assert.equal(run.steps.find((s) => s.name === 'mixnet.exit-ip').exitIp, '203.0.113.7');
  assert.equal(run.decisions.DENY, 0);
  assert.equal(run.sendsStillInFlightAtExit, 0);

  const again = runAgent(cwd);
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /plan: 0 payout/);
  assert.match(again.out, /already paid \(or pending\) today/);
  const j = readLedger(path.join(cwd, 'state/journal-bsc-testnet.jsonl'));
  assert.equal(j.filter((e) => e.event === 'signed').length, 5); // 4 payouts + 1 wrap, nothing new on re-run
  assert.ok(verifyLedger(path.join(cwd, 'state/journal-bsc-testnet.jsonl')).ok);
});

test('dry run signs but journals and sends nothing', () => {
  const cwd = tmp();
  const r = runAgent(cwd, ['--dry-run']);
  assert.equal(r.status, 0, r.out);
  assert.ok(!fs.existsSync(path.join(cwd, 'state/journal-bsc-testnet.jsonl')));
  const run = JSON.parse(fs.readFileSync(path.join(cwd, 'report/agent-run-dry.json'), 'utf8'));
  assert.equal(run.payouts.length, 4);
  assert.ok(run.payouts.flatMap((p) => p.txs).every((t) => t.status === 'dry-run'));
});

test('exit-IP echo: one timeout is retried and recorded; two stop the run before anything is signed', () => {
  const once = tmp();
  const r = runAgent(once, ['--dry-run'], { RIPYU_FAKE_SCENARIO: 'echo-timeout-once' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /\[retry\] mixnet\.exit-ip: attempt 1 failed/);
  const step = JSON.parse(fs.readFileSync(path.join(once, 'report/agent-run-dry.json'), 'utf8')).steps.find((s) => s.name === 'mixnet.exit-ip');
  assert.deepEqual([step.ok, step.exitIp, step.attempts, step.failures], [true, '203.0.113.7', 2, ['Error: operation timed out']]);

  const twice = tmp();
  const f = runAgent(twice, ['--dry-run'], { RIPYU_FAKE_SCENARIO: 'echo-timeout' });
  assert.notEqual(f.status, 0, f.out);
  assert.match(f.out, /\[FAIL\] mixnet\.exit-ip: Error: operation timed out/);
  const run = JSON.parse(fs.readFileSync(path.join(twice, 'report/agent-run-dry.json'), 'utf8'));
  assert.equal(run.steps.find((s) => s.name === 'mixnet.exit-ip').status, 'FAILED');
  assert.equal((run.payouts ?? []).length, 0, 'nothing planned or signed');
  // The failure is also kept under report/failed/, so a later run cannot overwrite it.
  const kept = fs.readdirSync(path.join(twice, 'report/failed'));
  assert.equal(kept.length, 1);
  assert.match(kept[0], /^agent-run-dry-\d{4}-\d\d-\d\dT/);
  assert.match(f.out, /failed run kept in report[\\/]failed[\\/]agent-run-dry-/);
  assert.ok(!fs.existsSync(path.join(once, 'report/failed')), 'a passing run keeps no failure copy');
});

test('insufficient balance: refused before anything is signed', () => {
  const cwd = tmp();
  const r = runAgent(cwd, [], { RIPYU_FAKE_SCENARIO: 'poor' });
  assert.equal(r.status, 1);
  assert.match(r.out, /balance 0 tBNB < needed/);
  assert.ok(!fs.existsSync(path.join(cwd, 'state/journal-bsc-testnet.jsonl')));
});

test('price jump above 5% between reads trips the breaker and stops payouts', () => {
  const cwd = tmp();
  const r = runAgent(cwd, [], { RIPYU_FAKE_SCENARIO: 'price-jump' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /circuit breaker open: price moved/);
  const run = JSON.parse(fs.readFileSync(path.join(cwd, 'report/agent-run.json'), 'utf8'));
  assert.ok(run.breaker.open);
  assert.ok(run.payouts.length < 4);
});

test('mainnet flags without the spend cap are refused before any network', () => {
  const r = runAgent(tmp(), ['--mainnet', '--confirm-mainnet']);
  assert.equal(r.status, 2);
  assert.match(r.out, /mainnet needs --max-spend-usd/);
  assert.doesNotMatch(r.out, /tunnel\.setup/);
});

test('refuses to run without the enforcing guard', () => {
  const r = runAgent(tmp(), [], {}, 'observe');
  assert.equal(r.status, 2);
  assert.match(r.out, /guard enforcing/);
});
