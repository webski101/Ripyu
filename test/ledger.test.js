import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { Ledger, verifyLedger, canonicalJSON, entryHash, GENESIS, readLedger } from '../src/guard/ledger.js';
import { tmpdir } from './helpers.js';

const sample = (i) => ({ layer: 'fetch', scheme: 'https', host: `h${i}.example.org`, port: 443, flowId: null, decision: 'DENY', reason: 'test', identityLinked: false });

test('canonicalJSON sorts keys at every depth and drops undefined', () => {
  assert.equal(canonicalJSON({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null }, u: undefined }), '{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}');
  assert.throws(() => canonicalJSON({ x: NaN }));
});

test('append builds a chain that verifies; root is the last hash', () => {
  const f = path.join(tmpdir(), 'l.jsonl');
  const l = new Ledger(f);
  const e = [0, 1, 2].map((i) => l.append(sample(i)));
  assert.deepEqual(e.map((x) => x.seq), [0, 1, 2]);
  assert.equal(e[0].prevHash, GENESIS);
  assert.equal(e[1].prevHash, e[0].hash);
  const { hash, ...body } = e[2];
  assert.equal(hash, entryHash(body.prevHash, body));
  const v = verifyLedger(f);
  assert.equal(v.ok, true);
  assert.equal(v.entries, 3);
  assert.equal(v.rootHash, e[2].hash);
});

test('a new Ledger on an existing file continues the chain', () => {
  const f = path.join(tmpdir(), 'l.jsonl');
  new Ledger(f).append(sample(0));
  const e = new Ledger(f).append(sample(1));
  assert.equal(e.seq, 1);
  assert.equal(verifyLedger(f).ok, true);
});

for (const [name, tamper, expect] of [
  ['edited field', (ls) => { const o = JSON.parse(ls[1]); o.decision = 'MIXNET'; ls[1] = JSON.stringify(o); }, /hash mismatch/],
  ['deleted line', (ls) => ls.splice(1, 1), /seq|prevHash/],
  ['swapped lines', (ls) => ([ls[0], ls[1]] = [ls[1], ls[0]]), /seq|prevHash/],
  ['rehashed edit (hash recomputed but chain broken)', (ls) => {
    const o = JSON.parse(ls[1]); o.host = 'evil.example.org'; const { hash, ...b } = o; o.hash = entryHash(b.prevHash, b); ls[1] = JSON.stringify(o);
  }, /prevHash/],
]) {
  test(`verify fails on ${name}`, () => {
    const f = path.join(tmpdir(), 'l.jsonl');
    const l = new Ledger(f);
    for (let i = 0; i < 4; i++) l.append(sample(i));
    const lines = fs.readFileSync(f, 'utf8').trim().split('\n');
    tamper(lines);
    fs.writeFileSync(f, `${lines.join('\n')}\n`);
    const v = verifyLedger(f);
    assert.equal(v.ok, false);
    assert.match(v.errors.join('\n'), expect);
  });
}

test('verify fails on an empty or missing ledger', () => {
  const f = path.join(tmpdir(), 'none.jsonl');
  assert.equal(verifyLedger(f).ok, false);
  fs.writeFileSync(f, '');
  assert.equal(verifyLedger(f).ok, false);
});

test('concurrent appends from worker threads keep one valid chain', async () => {
  const f = path.join(tmpdir(), 'l.jsonl');
  const mod = new URL('../src/guard/ledger.js', import.meta.url).href;
  const code = `import { workerData } from 'node:worker_threads'; const { Ledger } = await import(workerData.mod);
    const l = new Ledger(workerData.f); for (let i = 0; i < 25; i++) l.append({ layer: 'net', scheme: 'tcp', host: 'w', port: i, flowId: null, decision: 'DENY', reason: 'c', identityLinked: false });`;
  await Promise.all([0, 1, 2, 3].map(() => new Promise((res, rej) => {
    const w = new Worker(code, { eval: true, workerData: { mod, f } });
    w.on('error', rej);
    w.on('exit', (c) => (c === 0 ? res() : rej(new Error(`exit ${c}`))));
  })));
  const v = verifyLedger(f);
  assert.equal(v.ok, true, v.errors.join('\n'));
  assert.equal(v.entries, 100);
  assert.equal(new Set(readLedger(f).map((e) => e.thread)).size, 4);
});
