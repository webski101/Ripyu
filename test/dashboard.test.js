// The dashboard server under the enforcing guard: loopback only, Host/Origin/token checks, CSP,
// a guarded task end to end over the SSE stream. The test process itself is not guarded.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REGISTER_URL, ROOT, cleanEnv } from './helpers.js';

let proc;
let base;
before(async () => {
  const ledger = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ripyu-dash-')), 'dashboard.jsonl');
  proc = spawn(process.execPath, ['--import', REGISTER_URL, path.join(ROOT, 'src/dashboard/server.js'), '--ripyu-guard=enforce', '--ripyu-profile=dashboard', `--ripyu-ledger=${ledger}`], { cwd: ROOT, env: cleanEnv({ RIPYU_DASHBOARD_PORT: '0' }) });
  base = await new Promise((resolve, reject) => {
    let out = '';
    proc.stdout.on('data', (d) => { out += d; const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\//); if (m) resolve(`http://127.0.0.1:${m[1]}`); });
    proc.on('exit', (c) => reject(new Error(`server exited ${c}`)));
    setTimeout(() => reject(new Error(`no listen line: ${out}`)), 15_000);
  });
});
after(() => proc?.kill());

const token = async () => (await (await fetch(`${base}/`)).text()).match(/name="ripyu-token" content="([0-9a-f]{48})"/)[1];

test('page: strict CSP, no external URLs in what the page loads', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /connect-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.ok(!/unsafe-inline|unsafe-eval|https?:/.test(csp));
  const html = await res.text();
  assert.ok(!/(src|href)="(https?:)?\/\//.test(html), 'no external src/href in the page');
  assert.ok(!/<script>|style="/.test(html), 'no inline script or style');
  const js = await (await fetch(`${base}/app.js`)).text();
  const urls = js.match(/https?:\/\/[^\s'"`]+/g) ?? [];
  assert.deepEqual([...new Set(urls)], ['https://testnet.bscscan.com/tx/'], 'only the explorer link prefix (a link, not a request)');
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(js), 'data is rendered as text only');
});

test('fonts are bundled and served by this server (no font CDN)', async () => {
  const res = await fetch(`${base}/fonts/inter.woff2`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'font/woff2');
  assert.match(res.headers.get('content-security-policy'), /font-src 'self'/);
  const css = await (await fetch(`${base}/app.css`)).text();
  assert.ok(!/url\((["']?)(https?:)?\/\//.test(css), 'no external url() in the stylesheet');
});

test('the favicon is served by this server, from the same file as the public site', async () => {
  const res = await fetch(`${base}/favicon.svg`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await res.text(), fs.readFileSync(path.join(ROOT, 'assets/brand/favicon.svg'), 'utf8'));
  assert.ok((await (await fetch(`${base}/`)).text()).includes('<link rel="icon" href="/favicon.svg" type="image/svg+xml">'));
});

test('DNS rebinding and CSRF are refused', async () => {
  const t = await token();
  const port = new URL(base).port;
  const raw = (headers, method = 'GET', p = '/api/state') => new Promise((resolve) => {
    import('node:http').then(({ request }) => {
      const req = request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => { res.resume(); resolve(res.statusCode); });
      req.end();
    });
  });
  assert.equal(await raw({ host: `evil.example:${port}` }), 421);
  assert.equal(await raw({ host: `127.0.0.1:${port}` }), 200);
  assert.equal(await raw({ host: `127.0.0.1:${port}`, origin: 'https://evil.example', 'x-ripyu-token': t }, 'POST', '/api/run/verify'), 403);
  assert.equal(await raw({ host: `127.0.0.1:${port}`, origin: base }, 'POST', '/api/run/verify'), 403);
  assert.equal(await raw({ host: `127.0.0.1:${port}`, origin: base, 'x-ripyu-token': t }, 'POST', '/api/run/nope'), 404);
});

test('a task runs as a guarded child and its output arrives over the stream', async () => {
  const ctrl = new AbortController();
  const stream = await fetch(`${base}/api/stream?limit=5`, { signal: ctrl.signal });
  assert.equal(stream.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = stream.body.getReader();
  const events = [];
  const done = (async () => {
    let buf = '';
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) return;
      buf += new TextDecoder().decode(value);
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const type = block.match(/^event: (.+)$/m)?.[1];
        const data = block.match(/^data: (.+)$/m)?.[1];
        if (type) events.push({ type, data: JSON.parse(data) });
        if (type === 'task' && JSON.parse(data).type === 'end') return;
      }
    }
  })();
  const res = await fetch(`${base}/api/run/verify`, { method: 'POST', headers: { origin: base, 'x-ripyu-token': await token() } });
  assert.equal(res.status, 202);
  await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('task did not finish')), 30_000))]);
  ctrl.abort();
  assert.equal(events[0].type, 'backlog');
  const task = events.filter((e) => e.type === 'task').map((e) => e.data);
  assert.equal(task[0].type, 'start');
  assert.ok(task.some((t) => t.type === 'line' && /^OK {3}ledger[\\/]agent\.jsonl/.test(t.line)), JSON.stringify(task));
  assert.deepEqual(task.at(-1).exitCode, 0);
  const flows = await (await fetch(`${base}/api/flows`)).json();
  assert.ok(flows.flows.length >= 13 && flows.ledgers.every((l) => l.verified));
});
