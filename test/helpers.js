import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const REGISTER = path.join(ROOT, 'src/guard/register.js');
/** --import takes a URL or a specifier: a bare Windows path (C:\...) is read as scheme "c:". */
export const REGISTER_URL = pathToFileURL(REGISTER).href;
export const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ripyu-test-'));

/** Clean environment: no proxies, no inherited RIPYU_* settings. */
export function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(RIPYU_|NODE_USE_ENV_PROXY|NODE_OPTIONS)/.test(k) || /_proxy$/i.test(k)) continue;
    env[k] = v;
  }
  return { ...env, NODE_NO_WARNINGS: '1', ...extra };
}

/**
 * Run ESM code in a fresh node with the guard preloaded.
 * @returns {{ status: number, stdout: string, stderr: string, ledger: object[], ledgerPath: string }}
 */
export function runGuarded(code, { mode = 'enforce', profile = 'agent', manifest, timeout = 20_000 } = {}) {
  const dir = tmpdir();
  const ledgerPath = path.join(dir, 'ledger.jsonl');
  const env = cleanEnv({ RIPYU_GUARD: mode, RIPYU_PROFILE: profile, RIPYU_LEDGER: ledgerPath });
  if (manifest) {
    const m = path.join(dir, 'flows.json');
    fs.writeFileSync(m, JSON.stringify(manifest));
    env.RIPYU_MANIFEST = m;
  }
  const script = path.join(dir, 'main.mjs');
  fs.writeFileSync(script, code);
  const r = spawnSync(process.execPath, ['--import', REGISTER_URL, script], { cwd: ROOT, env, encoding: 'utf8', timeout });
  const ledger = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, ledger, ledgerPath };
}
