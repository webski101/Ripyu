import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compileManifest } from '../src/guard/compile.js';
import { decide, MIXNET, CLEARNET_EXCEPTION, DENY } from '../src/guard/decide.js';

const c = compileManifest(JSON.parse(fs.readFileSync(new URL('../ripyu.flows.json', import.meta.url), 'utf8')));
const RPC = 'bsc-testnet-dataseed.bnbchain.org';
const NYM_STACK = 'Error\n    at fetch (file:///x/src/guard/patches/fetch.js:1:1)\n    at __wbg_fetch (file:///x/node_modules/@nymproject/mix-tunnel/dist/node/node.js:1609:25)';
const WIN_STACK = 'Error\n    at __wbg_new (file:///C:/Users/u/Ripyu/node_modules/@nymproject/mix-tunnel/dist/node/node.js:1866:25)'.replaceAll('/', '\\');
const d = (scheme, host, port, layer, req) => decide(c, 'agent', { scheme, host, port }, layer, req);

test('mixFetch to a declared mixnet flow is MIXNET', () => {
  const r = d('https', RPC, 443, 'mixfetch', { url: new URL(`https://${RPC}/`) });
  assert.equal(r.decision, MIXNET);
  assert.equal(r.flowId, 'bsc-testnet-rpc');
});
test('mixFetch to an undeclared host is DENY', () => assert.equal(d('https', 'bscscan.com', 443, 'mixfetch').decision, DENY));
test('mixFetch to a clearnet exception is DENY', () => assert.equal(d('https', 'validator.nymtech.net', 443, 'mixfetch').decision, DENY));
test('global fetch to a mixnet flow is rerouted', () => {
  const r = d('https', RPC, 443, 'fetch', { url: new URL(`https://${RPC}/`) });
  assert.equal(r.decision, MIXNET);
  assert.equal(r.reroute, true);
});
test('the Nym API exception requires the mix-tunnel caller', () => {
  assert.equal(d('https', 'validator.nymtech.net', 443, 'fetch', { stack: NYM_STACK }).decision, CLEARNET_EXCEPTION);
  const r = d('https', 'validator.nymtech.net', 443, 'fetch', { stack: 'Error\n    at main (file:///x/scripts/evil.js:1:1)' });
  assert.equal(r.decision, DENY);
  assert.match(r.reason, /reserved for @nymproject\/mix-tunnel/);
});
test('the gateway WebSocket is allowed for mix-tunnel, also with Windows paths', () => {
  assert.equal(d('wss', 'gateway7.petroff-staking.space', 9001, 'websocket', { stack: WIN_STACK }).decision, CLEARNET_EXCEPTION);
  assert.equal(d('wss', 'evil.example.org', 9001, 'websocket', { stack: WIN_STACK }).decision, DENY);
});
test('plaintext is denied before anything else', () => {
  assert.match(d('http', RPC, 80, 'fetch').reason, /plaintext/);
  assert.match(d('ws', 'gateway7.petroff-staking.space', 9001, 'websocket').reason, /plaintext/);
});
test('identity tokens on a non-identity-linked flow are denied', () => {
  for (const [url, headers] of [
    [`https://${RPC}/v2/a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6`, undefined],
    [`https://${RPC}/?apikey=x`, undefined],
    [`https://${RPC}/?access_token=x`, undefined],
    [`https://${RPC}/`, { Authorization: 'Bearer x' }],
    [`https://${RPC}/`, new Headers({ cookie: 'a=b' })],
    [`https://${RPC}/`, [['X-API-Key', 'x']]],
  ]) {
    const r = d('https', RPC, 443, 'mixfetch', { url: new URL(url), headers });
    assert.equal(r.decision, DENY, url);
    assert.match(r.reason, /identity token/);
    assert.doesNotMatch(r.reason, /a1b2c3d4|Bearer|a=b/, 'reasons never include token values');
  }
});
test('a mixnet host reached at the socket layers is a bypass', () => {
  for (const layer of ['tls', 'net', 'https', 'http2']) {
    const r = d(layer === 'https' || layer === 'http2' ? 'https' : 'tls', RPC, 443, layer);
    assert.equal(r.decision, DENY, layer);
    assert.match(r.reason, /bypass/);
  }
});
test('lower layers of declared bootstrap flows pass', () => {
  assert.equal(d('tls', 'validator.nymtech.net', 443, 'tls').decision, CLEARNET_EXCEPTION);
  assert.equal(d('tcp', 'gateway7.petroff-staking.space', 9001, 'net').decision, CLEARNET_EXCEPTION);
  assert.equal(d('dns', 'validator.nymtech.net', 53, 'dns').decision, CLEARNET_EXCEPTION);
  assert.equal(d('dns', 'gateway7.petroff-staking.space', 53, 'dns').decision, CLEARNET_EXCEPTION);
});
test('undeclared DNS, raw TCP, UDP and child processes are denied', () => {
  assert.equal(d('dns', 'bscscan.com', 53, 'dns').decision, DENY);
  assert.equal(d('tcp', '1.1.1.1', 443, 'net').decision, DENY);
  assert.equal(d('udp', 'udp4', null, 'dgram').decision, DENY);
  assert.equal(d('process', 'curl', null, 'child_process').decision, DENY);
});
