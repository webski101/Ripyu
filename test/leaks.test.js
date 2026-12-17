// The full bypass suite in enforce mode, without a tunnel: every attempt must be blocked and logged.
// Nothing here reaches the network unless the guard is broken (and then this test fails).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, REGISTER, REGISTER_URL, cleanEnv, tmpdir } from './helpers.js';

test('bypass suite: 13/13 blocked and logged, extras blocked, ledger verifies', () => {
  const dir = tmpdir();
  const out = path.join(dir, 'leaks.json');
  const r = spawnSync(process.execPath, ['--import', REGISTER_URL, path.join(ROOT, 'src/canary/leaks.js'), '--no-tunnel', `--out=${out}`], {
    cwd: ROOT, encoding: 'utf8', timeout: 120_000,
    env: cleanEnv({ RIPYU_GUARD: 'enforce', RIPYU_PROFILE: 'leaks', RIPYU_LEDGER: path.join(dir, 'ledger.jsonl') }),
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const rep = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(rep.summary.required, 13);
  assert.equal(rep.summary.blockedAndLogged, 13);
  assert.equal(rep.summary.extrasBlocked, rep.summary.extras);
  for (const a of rep.attempts) {
    assert.equal(a.outcome, 'BLOCKED', a.id);
    assert.ok(a.ledger.some((e) => e.decision === 'DENY'), `${a.id} has a DENY entry`);
  }
  assert.equal(rep.ledger.verified, true);
  assert.ok(rep.attempts.find((a) => a.id === 'worker-fetch').ledger.some((e) => e.thread !== 0), 'worker DENY written by the worker thread');
});
