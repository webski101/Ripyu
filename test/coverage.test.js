import test from 'node:test';
import assert from 'node:assert/strict';
import { Guard } from '../src/guard/guard.js';

test('coveredBy matches only the same host and port from the named layers', () => {
  const g = new Guard({ mode: 'enforce', profile: 'agent', compiled: {}, ledger: { append() {} } });
  assert.equal(g.coveredBy(['tls'], 'a.example.org', 443), false);
  g.passthrough(() => {
    assert.equal(g.coveredBy(['tls'], 'A.example.org.', 443), true);
    assert.equal(g.coveredBy(['tls'], 'a.example.org', 8443), false, 'other port');
    assert.equal(g.coveredBy(['tls'], 'b.example.org', 443), false, 'other host');
    assert.equal(g.coveredBy(['fetch'], 'a.example.org', 443), false, 'other layer');
  }, { layer: 'tls', host: 'a.example.org', port: 443 });
  assert.equal(g.covering.length, 0);
});
