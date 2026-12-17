// The diagnostics-channel observer catches a socket that never passed the guard's net patch.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { install } from '../src/guard/patches/observer.js';

test('a socket that skipped the guard is recorded and destroyed when enforcing', async () => {
  const srv = net.createServer((s) => s.end());
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  const recorded = [];
  install({ approvedSockets: new WeakSet(), enforcing: true, record: (layer, d, r) => recorded.push({ layer, ...d, ...r }) });
  const s = net.connect(srv.address().port, '127.0.0.1'); // no guard patches installed in this process
  const closed = await new Promise((res) => { s.on('close', () => res(true)); s.on('error', () => {}); });
  srv.close();
  assert.equal(closed, true);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].layer, 'socket-observed');
  assert.equal(recorded[0].decision, 'DENY');
  assert.match(recorded[0].reason, /bypass detected/);
});
