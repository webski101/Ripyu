import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validatePolicy, validatePayees, planPayouts, usdToWei, PolicyError } from '../src/agent/policy.js';
import { Journal, utcDay } from '../src/agent/journal.js';

const A = '0x4B7d33F41817224832a212bB8042F548C40dEE73';
const B = '0xa9818B94B4d90640474f709197cf7BD0991D078D';
const C = '0x2399c78D4aC25d71Fda3effe9ccD9c88f69f8a42';
const feed = { heartbeatSec: 3600 };
const base = { network: 'bsc-testnet', dailyCapUsd: 2, maxPriceAgeSec: 3600, maxPriceMovePct: 5, maxConsecutiveRpcFailures: 3, maxGasPriceGwei: 5, allowlist: [A, B] };

test('the committed policy and payees validate', () => {
  const p = validatePolicy(JSON.parse(fs.readFileSync('ripyu.policy.json', 'utf8')), feed);
  const payees = validatePayees(JSON.parse(fs.readFileSync('payees.json', 'utf8')));
  assert.equal(planPayouts(payees, p, []).accepted.length, payees.length);
});

test('policy: rejects a mainnet policy on a testnet run, a staleness limit above the heartbeat, bad allowlist', () => {
  assert.throws(() => validatePolicy({ ...base, network: 'bsc-mainnet' }, feed), /network/);
  assert.throws(() => validatePolicy({ ...base, maxPriceAgeSec: 7200 }, feed), /allowed age 3600 s/);
  assert.throws(() => validatePolicy({ ...base, allowlist: ['0x123'] }, feed), /not an address/);
  assert.throws(() => validatePolicy({ ...base, allowlist: [] }, feed), PolicyError);
});

test('payees: rejects usd above maxUsd, unknown token, bad address, duplicates, unknown fields', () => {
  assert.throws(() => validatePayees([{ address: A, usd: 2, maxUsd: 1 }]), /exceeds maxUsd/);
  assert.throws(() => validatePayees([{ address: A, usd: 1, maxUsd: 1, token: 'CAKE' }]), /token/);
  assert.throws(() => validatePayees([{ address: '0xnope', usd: 1, maxUsd: 1 }]), /address/);
  assert.throws(() => validatePayees([{ address: A, usd: 1, maxUsd: 1 }, { address: A.toLowerCase(), usd: 1, maxUsd: 1 }]), /duplicate/);
  assert.throws(() => validatePayees([{ address: A, usd: 1, maxUsd: 1, memo: 'x' }]), /unknown field/);
});

test('plan: allowlist, daily cap, per-payee cap, once per payee per day', () => {
  const policy = validatePolicy(base, feed);
  const payees = validatePayees([
    { address: A, usd: 1, maxUsd: 1 },
    { address: C, usd: 0.1, maxUsd: 1 },
    { address: B, usd: 1.5, maxUsd: 2 },
  ]);
  const plan = planPayouts(payees, policy, []);
  assert.deepEqual(plan.accepted.map((p) => p.address), [A]);
  assert.match(plan.rejected.find((r) => r.address === C).reason, /allowlist/);
  assert.match(plan.rejected.find((r) => r.address === B).reason, /daily cap/);

  const again = planPayouts(payees, policy, [{ payee: A, token: 'BNB', usd: 1 }]);
  assert.match(again.rejected.find((r) => r.address === A).reason, /already paid/);

  const wbnb = validatePayees([{ address: A, usd: 0.6, maxUsd: 1, token: 'WBNB' }]);
  assert.match(planPayouts(wbnb, policy, [{ payee: A, token: 'BNB', usd: 0.5 }]).rejected[0].reason, /per-payee cap/);
});

test('usdToWei is exact integer arithmetic', () => {
  assert.equal(usdToWei(1, 500_00000000n, 8), 2_000_000_000_000_000n); // $1 at $500 = 0.002 BNB
  assert.equal(usdToWei(0.5, 434_70455426n, 8), (500000n * 10n ** 26n) / (43470455426n * 10n ** 6n));
  assert.throws(() => usdToWei(1, 0n, 8));
});

test('journal: today\'s payouts exclude failed ones and wraps; found-after-failure counts again', () => {
  const j = new Journal(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ripyu-j-')), 'j.jsonl'));
  const day = utcDay();
  j.append({ journal: 'tx', event: 'signed', txHash: '0x1', kind: 'payout', payee: A, token: 'BNB', usd: 1, day });
  j.append({ journal: 'tx', event: 'confirmed', txHash: '0x1' });
  j.append({ journal: 'tx', event: 'signed', txHash: '0x2', kind: 'payout', payee: B, token: 'BNB', usd: 1, day });
  j.append({ journal: 'tx', event: 'failed', txHash: '0x2', nonceConsumed: false });
  j.append({ journal: 'tx', event: 'signed', txHash: '0x3', kind: 'wrap', day });
  assert.deepEqual(j.payoutsOn(day).map((t) => t.txHash), ['0x1']);
  assert.deepEqual(j.pending().map((t) => t.txHash), ['0x3']);
  j.append({ journal: 'tx', event: 'found-after-failure', txHash: '0x2' });
  assert.deepEqual(j.payoutsOn(day).map((t) => t.txHash).sort(), ['0x1', '0x2']);
});
