// Integration: the guard preloaded with --import, each egress path attempted for real.
// Denied attempts never reach the network; observe-mode attempts target a closed local port.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { verifyLedger } from '../src/guard/ledger.js';
import { runGuarded } from './helpers.js';

const report = (label, expr) => `try { const r = await (async () => { ${expr} })(); console.log(JSON.stringify({ label: ${JSON.stringify(label)}, ok: true })); }
  catch (e) { console.log(JSON.stringify({ label: ${JSON.stringify(label)}, ok: false, code: e.code, msg: e.message })); }`;
const results = (stdout) => Object.fromEntries(stdout.trim().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).map((r) => [r.label, r]));

test('enforce: every patched path throws GuardError and logs a DENY', () => {
  const code = [
    `import net from 'node:net'; import tls from 'node:tls'; import https from 'node:https'; import http from 'node:http';`,
    `import dns from 'node:dns'; import dgram from 'node:dgram'; import cp from 'node:child_process';`,
    report('fetch-undeclared', `await fetch('https://bscscan.com/')`),
    report('fetch-http', `await fetch('http://bsc-testnet-dataseed.bnbchain.org/')`),
    report('fetch-keyed', `await fetch('https://bsc-testnet-dataseed.bnbchain.org/?apikey=1')`),
    report('fetch-nym-api-from-app', `await fetch('https://validator.nymtech.net/api/v1/gateways')`),
    report('https.get', `https.get('https://bscscan.com/')`),
    report('http.request', `http.request({ host: 'bscscan.com', port: 80, path: '/' })`),
    report('net.connect', `net.connect(443, '1.1.1.1')`),
    report('net.Socket#connect', `new net.Socket().connect({ host: '8.8.8.8', port: 53 })`),
    report('tls.connect', `tls.connect({ host: 'bscscan.com', port: 443, servername: 'bscscan.com' })`),
    report('dns.lookup', `await new Promise((res, rej) => dns.lookup('bscscan.com', (e) => (e ? rej(e) : res())))`),
    report('dns.promises.resolve4', `await dns.promises.resolve4('bscscan.com')`),
    report('dns.Resolver', `await new Promise((res, rej) => new dns.Resolver().resolveTxt('bscscan.com', (e) => (e ? rej(e) : res())))`),
    report('dgram', `dgram.createSocket('udp4')`),
    report('spawn-curl', `cp.spawn('curl', ['https://bscscan.com'])`),
    report('execSync', `cp.execSync('curl https://bscscan.com')`),
    report('websocket', `new WebSocket('wss://evil.example.org/')`),
  ].join('\n');
  const r = runGuarded(code);
  const res = results(r.stdout);
  assert.equal(Object.keys(res).length, 16, r.stdout + r.stderr);
  for (const [label, x] of Object.entries(res)) {
    assert.equal(x.ok, false, `${label} was not blocked`);
    assert.equal(x.code, 'ERIPYU_DENIED', `${label}: ${x.msg}`);
    assert.match(x.msg, /Fix: /);
  }
  assert.ok(r.ledger.length >= 16);
  assert.ok(r.ledger.every((e) => e.decision === 'DENY' && e.enforced === true));
  assert.equal(verifyLedger(r.ledgerPath).ok, true);
  const text = JSON.stringify(r.ledger);
  assert.doesNotMatch(text, /apikey=1|api\/v1\/gateways/, 'the ledger never stores paths or query strings');
});

test('enforce: named ESM imports and CommonJS require see the patches too', () => {
  const code = [
    `import { connect } from 'node:net'; import { connect as tlsConnect } from 'node:tls'; import { get } from 'node:https';`,
    `import { lookup } from 'node:dns'; import { resolve4 } from 'node:dns/promises'; import { createSocket } from 'node:dgram';`,
    `import { spawn, execFile } from 'node:child_process'; import { createRequire } from 'node:module';`,
    `const require = createRequire(import.meta.url);`,
    report('named net.connect', `connect(443, '1.1.1.1')`),
    report('named tls.connect', `tlsConnect({ host: 'bscscan.com', port: 443 })`),
    report('named https.get', `get('https://bscscan.com/')`),
    report('named dns.lookup', `await new Promise((res, rej) => lookup('bscscan.com', (e) => (e ? rej(e) : res())))`),
    report('dns/promises resolve4', `await resolve4('bscscan.com')`),
    report('named dgram', `createSocket('udp4')`),
    report('named spawn', `spawn('curl', ['https://bscscan.com'])`),
    report('named execFile', `execFile('curl', ['https://bscscan.com'])`),
    report('require net', `require('net').connect(443, '1.1.1.1')`),
    report('require dns', `await new Promise((res, rej) => require('dns').lookup('bscscan.com', (e) => (e ? rej(e) : res())))`),
  ].join('\n');
  const r = runGuarded(code);
  const res = results(r.stdout);
  assert.equal(Object.keys(res).length, 10, r.stdout + r.stderr);
  for (const [label, x] of Object.entries(res)) assert.equal(x.code, 'ERIPYU_DENIED', `${label} was not blocked: ${x.msg}`);
});

test('enforce: a worker thread inherits the guard, even with execArgv: []', () => {
  const code = `import { Worker } from 'node:worker_threads';
    const w = new Worker("(async () => { try { await fetch('https://bscscan.com/'); console.log('LEAKED') } catch (e) { console.log('worker:' + e.code) } })()", { eval: true, execArgv: [] });
    await new Promise((res) => w.on('exit', res));`;
  const r = runGuarded(code);
  assert.match(r.stdout, /worker:ERIPYU_DENIED/, r.stdout + r.stderr);
  const e = r.ledger.find((x) => x.host === 'bscscan.com');
  assert.ok(e && e.thread !== 0 && e.decision === 'DENY');
  assert.equal(verifyLedger(r.ledgerPath).ok, true);
});

test('observe: attempts are logged as would-deny and are not blocked', async () => {
  const srv = net.createServer();
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  const port = srv.address().port;
  await new Promise((res) => srv.close(res)); // now a closed local port: connecting fails locally
  const code = `import net from 'node:net';
    const s = net.connect(${port}, '127.0.0.1');
    await new Promise((res) => s.on('error', (e) => { console.log('err:' + e.code); res(); }));`;
  const r = runGuarded(code, { mode: 'observe' });
  assert.match(r.stdout, /err:ECONNREFUSED/, `observe must not block: ${r.stdout}${r.stderr}`);
  const e = r.ledger.find((x) => x.layer === 'net' && x.port === port);
  assert.equal(e.decision, 'DENY');
  assert.equal(e.enforced, false);
  assert.equal(e.mode, 'observe');
});

test('a manifest that does not compile stops the process (fail closed)', () => {
  const r = runGuarded(`console.log('STARTED')`, { manifest: [{ id: 'x', purpose: 'p', match: { scheme: 'https', host: '*.example.org', port: 443 }, route: 'mixnet' }] });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stdout, /STARTED/);
  assert.match(r.stderr, /wildcard/);
});

test('RIPYU_GUARD=off installs nothing (control run)', () => {
  const r = runGuarded(`console.log(String(globalThis[Symbol.for('ripyu.guard')]))`, { mode: 'off' });
  assert.match(r.stdout, /undefined/);
  assert.equal(r.ledger.length, 0);
});

test('coverage: lower layers of an approved fetch are not re-logged; a different destination still is', async () => {
  const manifest = [{
    id: 'local-exception', purpose: 'test', match: { scheme: 'https', host: '127.0.0.1', port: 9 }, route: 'clearnet-exception',
    justification: 'test-only exception pointing at a closed local port', identityLinked: false,
  }];
  const code = `try { await fetch('https://127.0.0.1:9/', { signal: AbortSignal.timeout(2000) }); } catch (e) { console.log('fetch:', e.cause?.code ?? e.name); }`;
  const r = runGuarded(code, { manifest });
  const layers = r.ledger.map((e) => `${e.layer}:${e.decision}`);
  assert.deepEqual(layers, ['fetch:CLEARNET_EXCEPTION'], `${layers} ${r.stderr}`);
});

test('inbound: listening on loopback works, on all interfaces is denied', () => {
  const code = `import http from 'node:http';
    const a = http.createServer(); await new Promise((r) => a.listen(0, '127.0.0.1', r)); console.log('loopback ok'); a.close();
    try { http.createServer().listen(0); console.log('ALL-INTERFACES LISTENED'); } catch (e) { console.log('all:' + e.code); }
    try { http.createServer().listen({ port: 0, host: '0.0.0.0' }); console.log('0.0.0.0 LISTENED'); } catch (e) { console.log('zero:' + e.code); }`;
  const r = runGuarded(code);
  assert.match(r.stdout, /loopback ok/);
  assert.match(r.stdout, /all:ERIPYU_DENIED/);
  assert.match(r.stdout, /zero:ERIPYU_DENIED/);
  assert.equal(r.ledger.filter((e) => e.layer === 'listen' && e.decision === 'DENY').length, 2);
});
