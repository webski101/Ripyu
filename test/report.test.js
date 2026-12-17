// Phase 4: the measurement script (under the real guard, fake endpoints on both sides) and the
// report builder (on fixture measurements). No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generatePrivateKey } from 'viem/accounts';
import { readLedger } from '../src/guard/ledger.js';
import { percentile, stats } from '../scripts/report-build.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = (p) => pathToFileURL(path.join(ROOT, p)).href;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ripyu-report-'));

function measure(cwd, env = {}, guardArgs = ['--ripyu-guard=enforce', '--ripyu-profile=report']) {
  const r = spawnSync(process.execPath, [
    '--import', url('test/fixtures/fake-direct-fetch.js'),
    '--import', url('src/guard/register.js'),
    '--import', url('test/fixtures/tunnel-hook.js'),
    path.join(ROOT, 'scripts/report-measure.js'),
    ...guardArgs, `--ripyu-ledger=${path.join(cwd, 'ledger/report.jsonl')}`, `--ripyu-manifest=${path.join(ROOT, 'ripyu.flows.json')}`,
  ], { cwd, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, PRIVATE_KEY_TESTNET: generatePrivateKey(), PRIVATE_KEY_BASELINE: generatePrivateKey(), RIPYU_IP_SALT: 'a'.repeat(64), RIPYU_LATENCY_N: '3', ...env } });
  return { ...r, out: `${r.stdout}\n${r.stderr}` };
}

test('measure: direct goes out as declared report-only clearnet, mixnet as mixnet; direct IP never written', () => {
  const cwd = tmp();
  const r = measure(cwd);
  assert.equal(r.status, 0, r.out);
  const text = fs.readFileSync(path.join(cwd, 'report/measurements.json'), 'utf8');
  assert.ok(!text.includes('198.51.100.23') && !r.out.includes('198.51.100.23'), 'direct IP must never appear unmasked');
  const m = JSON.parse(text);
  assert.equal(m.echo.length, 2);
  for (const e of m.echo) {
    assert.equal(e.direct.masked, '198.51.x.x');
    assert.match(e.direct.commitment, /^[0-9a-f]{64}$/);
    assert.equal(e.mixnet.exitIp, '203.0.113.7');
    assert.equal(e.check.status, 'PASSED');
  }
  assert.equal(m.latency.flows.length, 4);
  for (const f of m.latency.flows) {
    assert.equal(f.samples.mixnet.length, 3);
    assert.equal(f.samples.direct.length, 3);
    assert.equal(f.warmup.mixnet.length, 2);
    assert.ok(f.samples.direct.every((s) => s.ok), JSON.stringify(f.samples.direct));
  }
  assert.notEqual(m.addresses.mixnetReads, m.addresses.directReads);
  const ledger = readLedger(path.join(cwd, 'ledger/report.jsonl'));
  const flows = new Set(ledger.map((e) => `${e.decision}:${e.flowId}`));
  assert.ok(flows.has('CLEARNET_EXCEPTION:baseline-rpc-direct'));
  assert.ok(flows.has('CLEARNET_EXCEPTION:baseline-echo-ipify-direct'));
  assert.ok(flows.has('CLEARNET_EXCEPTION:baseline-echo-checkip-direct'));
  assert.ok(ledger.every((e) => e.decision !== 'DENY' && e.flowId !== null), 'no undeclared or denied request');
});

test('measure: a "mixnet" echo that returns the direct IP FAILS and stays masked', () => {
  const cwd = tmp();
  const r = measure(cwd, { RIPYU_FAKE_DIRECT_IP: '203.0.113.7' });
  assert.equal(r.status, 0, r.out);
  const text = fs.readFileSync(path.join(cwd, 'report/measurements.json'), 'utf8');
  assert.ok(!text.includes('203.0.113.7'));
  const m = JSON.parse(text);
  assert.ok(m.echo.every((e) => e.check.status === 'FAILED' && e.mixnet.equalsDirect && e.mixnet.masked === '203.0.x.x'));
});

test('measure: refuses outside the report profile (the agent profile has no direct baseline)', () => {
  const r = measure(tmp(), {}, ['--ripyu-guard=enforce', '--ripyu-profile=agent']);
  assert.equal(r.status, 2);
  assert.match(r.out, /report profile/);
});

test('percentile is nearest-rank; stats keep failures', () => {
  const a = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.equal(percentile(a, 0.5), 10);
  assert.equal(percentile(a, 0.95), 19);
  assert.equal(percentile([], 0.5), null);
  const s = stats([{ ok: true, ms: 5 }, { ok: false, ms: 1, error: 'E: x' }, { ok: true, ms: 3 }]);
  assert.deepEqual([s.status, s.ok, s.failed, s.min, s.max, s.p50], ['PARTIAL', 2, 1, 3, 5, 3]);
  assert.equal(stats([{ ok: false, error: 'E: y' }]).status, 'FAILED');
});

test('build: report from fixture measurements passes all checks and shows FAILED samples honestly', () => {
  const cwd = tmp();
  for (const d of ['report', 'ledger', 'state']) fs.cpSync(path.join(ROOT, d), path.join(cwd, d), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'ripyu.flows.json'), path.join(cwd, 'ripyu.flows.json'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(cwd, 'node_modules'), 'junction');
  const samples = (base, fail = 0) => Array.from({ length: 20 }, (_, i) => (i < fail ? { ok: false, status: 'FAILED', ms: 60000, error: 'TimeoutError: timed out' } : { ok: true, ms: base + i }));
  const flow = (name, failMix = 0) => ({ flow: name, warmup: { mixnet: [], direct: [] }, samples: { mixnet: samples(700, failMix), direct: samples(200) } });
  const m = {
    startedAt: '2026-12-17T15:00:00.000Z', node: 'v24.14.1', guard: { profile: 'report' },
    addresses: { mixnetReads: '0xA', directReads: '0xB' }, ipCommitment: { saltFromEnv: true },
    tunnel: { ok: true, setupMs: 11111.1, opts: { disableCoverTraffic: false, disablePoissonTraffic: false } },
    echo: ['api.ipify.org', 'checkip.amazonaws.com'].map((service) => ({ service, direct: { ok: true, ms: 300, masked: '198.51.x.x', commitment: 'c'.repeat(64) }, mixnet: { ok: true, ms: 900, exitIp: '203.0.113.7' }, check: { status: 'PASSED', reason: 'differs' } })),
    latency: { n: 20, warmup: 2, method: 'm', flows: [flow('eth_blockNumber'), flow('eth_call'), flow('eth_getBalance', 2), flow('eth_getTransactionCount', 20)] },
  };
  fs.writeFileSync(path.join(cwd, 'report/measurements.json'), JSON.stringify(m));
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/report-build.js')], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const md = fs.readFileSync(path.join(cwd, 'docs/ROUTING_REPORT.md'), 'utf8');
  assert.match(md, /undeclared flows: 0/);
  assert.match(md, /\| eth_blockNumber \| 709 \| 718 \| 700 \| 719 \| 209 \| 218 \| 200 \| 219 \| \+500 ms \| 3\.39× \|/);
  assert.match(md, /\| eth_getBalance \| 710 \| 719 \| 702 \| 719 \(2 of 20 FAILED\)/);
  assert.match(md, /\| eth_getTransactionCount \| \*\*FAILED\*\* \(20\/20\): TimeoutError: timed out/);
  assert.match(md, /Cover traffic and Poisson sending: \*\*ON\*\*/);
  const rep = JSON.parse(fs.readFileSync(path.join(cwd, 'report/report.json'), 'utf8'));
  assert.ok(rep.checks.every((c) => c.status === 'PASSED'), JSON.stringify(rep.checks));
});
