import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compileManifest, ManifestError } from '../src/guard/compile.js';

const ok = () => ({ id: 'rpc', purpose: 'p', match: { scheme: 'https', host: 'rpc.example.org', port: 443 }, route: 'mixnet', identityLinked: false });
const clear = (o = {}) => ({ id: 'boot', purpose: 'p', match: { scheme: 'https', host: 'boot.example.org', port: 443 }, route: 'clearnet-exception', justification: 'bootstrap traffic that cannot use the mixnet', identityLinked: false, ...o });
const rejects = (manifest, re) => assert.throws(() => compileManifest(manifest), (e) => e instanceof ManifestError && re.test(e.message));

test('the repository manifest compiles and is frozen', () => {
  const c = compileManifest(JSON.parse(fs.readFileSync(new URL('../ripyu.flows.json', import.meta.url), 'utf8')));
  assert.ok(Object.isFrozen(c) && Object.isFrozen(c.flows) && Object.isFrozen(c.flows[0].match) && Object.isFrozen(c.table.agent));
  assert.throws(() => { c.flows[0].route = 'clearnet-exception'; });
  assert.equal(c.table.agent['https://bsc-testnet-dataseed.bnbchain.org:443'][0].route, 'mixnet');
});

test('rejects wildcard and pattern hosts', () => {
  for (const host of ['*.example.org', '*', 'rpc?.example.org', 'rpc.example.(org|com)']) rejects([{ ...ok(), match: { ...ok().match, host } }], /wildcard or pattern/);
});
test('rejects plaintext schemes', () => {
  rejects([{ ...ok(), match: { ...ok().match, scheme: 'http' } }], /plaintext/);
  rejects([clear({ match: { scheme: 'ws', host: 'gw.example.org', port: 9000 } })], /plaintext/);
});
test('rejects clearnet exceptions without a justification', () => {
  rejects([clear({ justification: undefined })], /justification/);
  rejects([clear({ justification: 'short' })], /justification/);
});
test('rejects identity-linked flows without a justification', () => {
  rejects([{ ...ok(), identityLinked: true }], /identity-linked flows need a justification/);
});
test('rejects duplicate ids and duplicate destinations', () => {
  rejects([ok(), ok()], /duplicate id/);
  rejects([ok(), { ...ok(), id: 'rpc2' }], /both declare/);
});
test('allows one destination as mixnet and as clearnet in different routes', () => {
  const c = compileManifest([ok(), clear({ id: 'baseline', match: ok().match, profiles: ['report'] })]);
  assert.equal(c.table.report['https://rpc.example.org:443'].length, 2);
  assert.equal(c.table.agent['https://rpc.example.org:443'].length, 1);
});
test('rejects other malformed entries', () => {
  rejects([], /non-empty/);
  rejects([{ ...ok(), extra: 1 }], /unknown field/);
  rejects([{ ...ok(), match: { ...ok().match, port: 0 } }], /port/);
  rejects([{ ...ok(), match: { ...ok().match, host: 'RPC.example.org' } }], /lowercase/);
  rejects([{ ...ok(), match: { ...ok().match, scheme: 'wss' } }], /mixnet flows must be https/);
  rejects([{ ...ok(), profiles: ['prod'] }], /unknown profile/);
  rejects([clear({ match: { scheme: 'dns', host: 'boot.example.org', port: 5353 } })], /port 53/);
});
