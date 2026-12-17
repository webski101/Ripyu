// The guarded-child rule (dashboard buttons) and the worker-argv hole found in Phase 5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { guardedChild } from '../src/guard/children.js';
import { runGuarded, ROOT } from './helpers.js';

const REG = 'file:///x/src/guard/register.js';
const node = process.execPath;
const o = (extra = {}) => ({ registerUrl: REG, profile: 'dashboard', ...extra });
const script = path.join(ROOT, 'scripts/verify-ledger.js');

test('allowed: node running a repo script, rewritten with the guard preloaded and forced on', () => {
  const r = guardedChild('spawn', [node, [script, '--ripyu-profile=agent'], { env: { NODE_OPTIONS: '--require evil.js', RIPYU_GUARD: 'off', RIPYU_MANIFEST: '/tmp/open.json', KEEP: '1' } }], o());
  assert.deepEqual(r[0], node);
  assert.deepEqual(r[1], ['--import', REG, script, '--ripyu-profile=agent']);
  assert.equal(r[2].env.RIPYU_GUARD, 'enforce');
  assert.equal(r[2].env.NODE_OPTIONS, undefined);
  assert.equal(r[2].env.RIPYU_MANIFEST, undefined);
  assert.equal(r[2].env.KEEP, '1');
  const f = guardedChild('fork', [script, ['--x']], o());
  assert.deepEqual(f[2].execArgv, ['--import', REG]);
});

test('denied: other profiles, shells, other programs, eval, outside the repo, node_modules, guard off, manifest swap', () => {
  const no = (name, args, extra) => assert.equal(guardedChild(name, args, o(extra)), null, JSON.stringify(args));
  no('spawn', [node, [script]], { profile: 'agent' });
  no('spawn', [node, [script]], { profile: 'leaks' });
  no('spawn', [node, [script], { shell: true }]);
  no('spawn', ['curl', ['https://example.com']]);
  no('exec', [`${node} ${script}`]);
  no('execFile', [node, [script]]);
  no('spawn', [node, ['-e', 'fetch("https://example.com")']]);
  no('spawn', [node, ['--import', 'evil.js', script]]);
  no('spawn', [node, ['/tmp/elsewhere.js']]);
  no('spawn', [node, [path.join(ROOT, 'node_modules/ethers/lib.esm/index.js')]]);
  no('spawn', [node, [path.join(ROOT, 'package.json')]]);
  no('spawn', [node, [script, '--ripyu-guard=off']]);
  no('spawn', [node, [script, '--ripyu-guard=observe']]);
  no('spawn', [node, [script, '--ripyu-manifest=/tmp/open.json']]);
  no('fork', [script, [], { execArgv: ['--inspect'] }]);
  no('fork', [script, [], { execPath: '/usr/bin/other' }]);
});

test('end to end, dashboard profile: curl and node -e are still denied; a guarded child runs and its own guard blocks it', () => {
  fs.mkdirSync(path.join(ROOT, '.cache'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(ROOT, '.cache', 'child-'));
  const childLedger = path.join(dir, 'child.jsonl');
  const childScript = path.join(dir, 'child.mjs');
  fs.writeFileSync(childScript, "try { await fetch('https://icanhazip.com/'); console.log('CHILD LEAKED') } catch (e) { console.log('child:' + e.code) }\n");
  const r = runGuarded(`
    import { spawn, spawnSync } from 'node:child_process';
    try { spawn('curl', ['https://icanhazip.com/']); console.log('curl started') } catch (e) { console.log('curl:' + e.code) }
    try { spawnSync(process.execPath, ['-e', '1']); console.log('eval started') } catch (e) { console.log('eval:' + e.code) }
    const out = spawnSync(process.execPath, [${JSON.stringify(childScript)}, '--ripyu-guard=enforce', '--ripyu-profile=agent', ${JSON.stringify(`--ripyu-ledger=${childLedger}`)}], { encoding: 'utf8' });
    console.log('child said: ' + out.stdout.trim());
  `, { profile: 'dashboard' });
  assert.match(r.stdout, /curl:ERIPYU_DENIED/);
  assert.match(r.stdout, /eval:ERIPYU_DENIED/);
  assert.match(r.stdout, /child said: child:ERIPYU_DENIED/, r.stdout + r.stderr);
  const child = fs.readFileSync(childLedger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(child.some((e) => e.decision === 'DENY' && e.host === 'icanhazip.com' && e.profile === 'agent' && e.mode === 'enforce'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a worker cannot switch its guard off or change profile through argv or env', () => {
  const r = runGuarded(`
    import { Worker } from 'node:worker_threads';
    for (const opts of [{ argv: ['--ripyu-guard=off'] }, { env: { RIPYU_GUARD: 'off' } }, { argv: ['--ripyu-profile=report'] }]) {
      await new Promise((res) => {
        const w = new Worker("(async () => { try { await fetch('https://icanhazip.com/'); console.log('LEAKED') } catch (e) { console.log('worker:' + e.code) } })()", { eval: true, ...opts });
        w.on('exit', res);
      });
    }
  `);
  assert.equal((r.stdout.match(/worker:ERIPYU_DENIED/g) ?? []).length, 3, r.stdout + r.stderr);
  assert.ok(r.ledger.filter((e) => e.thread !== 0).every((e) => e.mode === 'enforce' && e.profile === 'agent'));
});
