import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { keccak256 } from 'viem';
import { createRpc, CircuitBreaker, breakerFetch, BreakerOpen } from '../src/chain/rpc.js';
import { Sender } from '../src/chain/payout.js';
import { Journal } from '../src/agent/journal.js';
import { verifyLedger } from '../src/guard/ledger.js';
import { FakeChain } from './fakechain.js';

const PAYEE = '0x4B7d33F41817224832a212bB8042F548C40dEE73';

function setup({ journalFile, account, breaker } = {}) {
  account ??= privateKeyToAccount(generatePrivateKey());
  const chain = new FakeChain(account.address);
  journalFile ??= path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ripyu-payout-')), 'journal.jsonl');
  const journal = new Journal(journalFile);
  const fetchFn = breaker ? breakerFetch(chain.fetchFn(), breaker) : chain.fetchFn();
  const rpc = createRpc({ url: 'https://fake.invalid', fetchFn });
  const sender = new Sender({ rpc, journal, account, chainId: 97, maxGasPriceWei: 5_000_000_000n, explorer: 'https://testnet.bscscan.com', pollMs: 2, receiptTimeoutMs: 300, sendWaitMs: 40, rebroadcastAfterMs: 10_000 });
  return { chain, journal, sender, account, journalFile, rpc };
}
const meta = (usd = 0.5) => ({ kind: 'payout', payee: PAYEE, token: 'BNB', usd });
const events = (journal) => journal.entries().map((e) => e.event);

test('happy path: signed is journaled with the raw bytes before the broadcast, then confirmed', async () => {
  const { chain, journal, sender, journalFile } = setup();
  const r = await sender.submit({ to: PAYEE, value: 10n ** 15n }, meta());
  assert.equal(r.status, 'confirmed');
  assert.equal(chain.sends.length, 1);
  assert.equal(r.txHash, keccak256(chain.sends[0]));
  assert.equal(r.url, `https://testnet.bscscan.com/tx/${r.txHash}`);
  assert.deepEqual(events(journal), ['signed', 'broadcast', 'confirmed']);
  assert.equal(journal.entries()[0].raw, chain.sends[0]);
  assert.ok(verifyLedger(journalFile).ok);
});

test('send never answers but the tx landed: the hash lookup finds it, no rebroadcast', async () => {
  const { chain, sender } = setup();
  chain.sendBehaviour = ['hang-land'];
  const r = await sender.submit({ to: PAYEE, value: 1n }, meta());
  assert.equal(r.status, 'confirmed');
  assert.equal(chain.sends.length, 1);
});

test('transport error and the node never got it: rebroadcasts the SAME raw bytes', async () => {
  const { chain, sender } = setup();
  chain.sendBehaviour = ['drop', 'ok'];
  const r = await sender.submit({ to: PAYEE, value: 1n }, meta());
  assert.equal(r.status, 'confirmed');
  assert.equal(chain.sends.length, 2);
  assert.equal(chain.sends[0], chain.sends[1]);
  assert.ok(chain.calls.indexOf('eth_getTransactionByHash') < chain.calls.lastIndexOf('eth_sendRawTransaction'), 'looked up before rebroadcasting');
});

test('"already known" counts as accepted', async () => {
  const { chain, sender } = setup();
  chain.sendBehaviour = ['already-known'];
  const r = await sender.submit({ to: PAYEE, value: 1n }, meta());
  assert.equal(r.status, 'confirmed');
  assert.equal(chain.sends.length, 1);
});

test('nonce taken by a different transaction: failed, nothing new is signed or sent', async () => {
  const { chain, journal, sender } = setup();
  chain.sendBehaviour = ['drop'];
  chain.autoMine = false;
  const orig = chain.handle.bind(chain);
  chain.handle = (m, p) => {
    const out = orig(m, p);
    if (m === 'eth_sendRawTransaction') chain.latestNonce += 1; // someone else's tx with our nonce was mined
    return out;
  };
  const r = await sender.submit({ to: PAYEE, value: 1n }, meta());
  assert.equal(r.status, 'failed');
  assert.equal(r.nonceConsumed, true);
  assert.equal(chain.sends.length, 1);
  assert.equal(journal.entries().filter((e) => e.event === 'signed').length, 1);
});

test('definitive rejection (insufficient funds): failed once, not retried', async () => {
  const { chain, sender } = setup();
  chain.sendBehaviour = ['reject', 'reject', 'reject'];
  const r = await sender.submit({ to: PAYEE, value: 1n }, meta());
  assert.equal(r.status, 'failed');
  assert.equal(r.nonceConsumed, false);
  assert.match(r.reason, /insufficient funds/);
  assert.equal(chain.sends.length, 1);
});

test('"nonce too low" because our own tx was already mined: lookup finds it, confirmed, no resend', async () => {
  const { chain, sender } = setup();
  chain.sendBehaviour = ['nonce-low'];
  chain.autoMine = false;
  const orig = chain.handle.bind(chain);
  chain.handle = (m, p) => {
    if (m === 'eth_sendRawTransaction') { chain.pool.set(keccak256(p[0]), p[0]); chain.mine(); }
    return orig(m, p); // answers "nonce too low"
  };
  const r = await sender.submit({ to: PAYEE, value: 1n }, meta());
  assert.equal(r.status, 'confirmed');
  assert.equal(chain.sends.length, 1);
});

test('reverted receipt: failed with the nonce consumed', async () => {
  const { chain, sender } = setup();
  const orig = chain.handle.bind(chain);
  chain.handle = (m, p) => {
    if (m === 'eth_sendRawTransaction') chain.revert.add(keccak256(p[0]));
    return orig(m, p);
  };
  const r = await sender.submit({ to: PAYEE, value: 1n }, meta());
  assert.equal(r.status, 'failed');
  assert.match(r.reason, /reverted/);
});

test('no receipt in time: left pending in the journal, not failed', async () => {
  const { chain, journal, sender } = setup();
  chain.autoMine = false;
  const r = await sender.submit({ to: PAYEE, value: 1n }, meta());
  assert.equal(r.status, 'pending');
  assert.equal(journal.pending().length, 1);
});

test('crash after journaling, before broadcast: recovery sends exactly those bytes', async () => {
  const first = setup();
  const signed = await first.sender.sign(await first.sender.prepare({ to: PAYEE, value: 7n }));
  first.sender.record(signed, meta()); // process "dies" here
  const again = setup({ journalFile: first.journalFile, account: first.account });
  const results = await again.sender.recover();
  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'confirmed');
  assert.deepEqual(again.chain.sends, [signed.raw]);
  assert.equal(again.journal.pending().length, 0);
});

test('recovery of a tx that already landed: no send at all', async () => {
  const first = setup();
  const signed = await first.sender.sign(await first.sender.prepare({ to: PAYEE, value: 7n }));
  first.sender.record(signed, meta());
  const again = setup({ journalFile: first.journalFile, account: first.account });
  again.chain.pool.set(signed.txHash, signed.raw);
  const results = await again.sender.recover();
  assert.equal(results[0].status, 'confirmed');
  assert.equal(again.chain.sends.length, 0);
});

test('nonce never goes below what the journal already used (lagging RPC backend)', async () => {
  const { chain, sender } = setup();
  await sender.submit({ to: PAYEE, value: 1n }, meta());
  chain.staleNonceReads = 1;
  const p = await sender.prepare({ to: PAYEE, value: 1n });
  assert.equal(p.nonce, 1);
});

test('estimateGas error from a lagging backend is retried before anything is signed', async () => {
  const { chain, sender } = setup();
  chain.estimateFailures = 1;
  const r = await sender.submit({ to: PAYEE, value: 1n }, meta());
  assert.equal(r.status, 'confirmed');
  chain.estimateFailures = 5;
  await assert.rejects(sender.submit({ to: PAYEE, value: 1n }, meta()), /execution reverted/);
  assert.equal(chain.sends.length, 1);
});

test('dry run signs and hashes but journals and sends nothing', async () => {
  const { chain, journal, sender } = setup();
  const r = await sender.submit({ to: PAYEE, value: 1n }, meta(), { dryRun: true });
  assert.equal(r.status, 'dry-run');
  assert.match(r.txHash, /^0x[0-9a-f]{64}$/);
  assert.equal(chain.sends.length, 0);
  assert.equal(journal.entries().length, 0);
});

test('gas price above the policy cap is refused before signing', async () => {
  const { chain, journal, sender } = setup();
  sender.maxGasPriceWei = 1n;
  await assert.rejects(sender.submit({ to: PAYEE, value: 1n }, meta()), /above the policy cap/);
  assert.equal(chain.sends.length + journal.entries().length, 0);
});

test('breaker: 3 consecutive transport failures trip it and stop all requests', async () => {
  const breaker = new CircuitBreaker({ maxConsecutiveFailures: 3 });
  const failing = breakerFetch(async () => { throw new TypeError('fetch failed'); }, breaker);
  const rpc = createRpc({ url: 'https://fake.invalid', fetchFn: failing });
  for (let i = 0; i < 3; i++) await assert.rejects(rpc.call('eth_blockNumber'));
  await assert.rejects(rpc.call('eth_blockNumber'), BreakerOpen);
  assert.match(breaker.openReason, /3 consecutive RPC failures/);
});

test('breaker: a success resets the failure count', async () => {
  const breaker = new CircuitBreaker({ maxConsecutiveFailures: 3 });
  breaker.failure('a'); breaker.failure('b'); breaker.success(); breaker.failure('c'); breaker.failure('d');
  assert.equal(breaker.openReason, null);
});

test('breaker: a price move above 5% between reads trips it', () => {
  const b = new CircuitBreaker({ maxPriceMovePct: 5 });
  b.price(400);
  b.price(419.9); // 4.975%
  assert.throws(() => b.price(441), BreakerOpen); // 5.02% from 419.9
  assert.throws(() => b.assertClosed(), /price moved/);
});

test('rpc.send is not aborted on timeout; settle() waits for it', async () => {
  let resolve;
  const rpc = createRpc({ url: 'https://fake.invalid', fetchFn: (_u, init) => { assert.equal(init.signal, undefined); return new Promise((r) => { resolve = r; }); } });
  await assert.rejects(rpc.send('eth_sendRawTransaction', ['0x'], { waitMs: 10 }), /not aborted/);
  setTimeout(() => resolve(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }))), 5);
  assert.equal(await rpc.settle(1000), 0);
});
