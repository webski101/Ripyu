// Builds the guard from settings and installs every patch. Called by register.js.
//
// Settings (flag wins over environment; both reach worker threads through process.env):
//   --ripyu-guard=enforce|observe|off      RIPYU_GUARD     (default enforce)
//   --ripyu-profile=agent|report|leaks|dashboard  RIPYU_PROFILE  (default agent)
//   --ripyu-ledger=<path>                  RIPYU_LEDGER    (default ledger/ripyu.jsonl)
//   --ripyu-manifest=<path>                RIPYU_MANIFEST  (default ripyu.flows.json)
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread } from 'node:worker_threads';
import { compileManifest, PROFILES } from './compile.js';
import { Ledger } from './ledger.js';
import { Guard, GUARD_KEY, MODES } from './guard.js';
import * as observer from './patches/observer.js';
import * as dnsPatch from './patches/dns.js';
import * as netPatch from './patches/net.js';
import * as tlsPatch from './patches/tls.js';
import * as httpPatch from './patches/http.js';
import * as dgramPatch from './patches/dgram.js';
import * as cpPatch from './patches/child_process.js';
import * as workerPatch from './patches/worker_threads.js';
import * as fetchPatch from './patches/fetch.js';
import * as wsPatch from './patches/websocket.js';
import * as listenPatch from './patches/listen.js';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function setting(flag, env, fallback) {
  const prefix = `--ripyu-${flag}=`;
  // A worker thread takes its settings from the environment only, which the worker patch fills
  // from the parent. Otherwise `new Worker(code, { argv: ['--ripyu-guard=off'] })` could switch its
  // own guard off: worker argv is appended to process.argv.
  const arg = isMainThread ? process.argv.find((a) => a.startsWith(prefix)) : undefined;
  const value = arg ? arg.slice(prefix.length) : process.env[env] || fallback;
  process.env[env] = value;
  return value;
}

export function settings() {
  return {
    mode: setting('guard', 'RIPYU_GUARD', 'enforce'),
    profile: setting('profile', 'RIPYU_PROFILE', 'agent'),
    ledgerPath: path.resolve(ROOT, setting('ledger', 'RIPYU_LEDGER', 'ledger/ripyu.jsonl')),
    manifestPath: path.resolve(ROOT, setting('manifest', 'RIPYU_MANIFEST', 'ripyu.flows.json')),
  };
}

export function installGuard() {
  if (globalThis[GUARD_KEY]) return globalThis[GUARD_KEY];
  const s = settings();
  if (!MODES.includes(s.mode)) throw new Error(`RIPYU_GUARD must be one of ${MODES.join(', ')}, got "${s.mode}"`);
  if (!PROFILES.includes(s.profile)) throw new Error(`RIPYU_PROFILE must be one of ${PROFILES.join(', ')}, got "${s.profile}"`);
  if (s.mode === 'off') {
    process.emitWarning('Ripyu guard is OFF: nothing is checked, logged or blocked.', { code: 'RIPYU_GUARD_OFF' });
    return undefined;
  }
  // Fail closed: an unreadable or invalid manifest stops the process here.
  const compiled = compileManifest(JSON.parse(fs.readFileSync(s.manifestPath, 'utf8')));
  const guard = new Guard({
    mode: s.mode,
    profile: s.profile,
    compiled,
    ledger: new Ledger(s.ledgerPath),
    manifestPath: s.manifestPath,
    registerUrl: pathToFileURL(path.join(ROOT, 'src/guard/register.js')).href,
  });
  Object.defineProperty(globalThis, GUARD_KEY, { value: guard, writable: false, configurable: false, enumerable: false });
  for (const p of [observer, dnsPatch, netPatch, tlsPatch, httpPatch, dgramPatch, cpPatch, workerPatch, fetchPatch, wsPatch, listenPatch]) p.install(guard);
  // ESM named imports of built-ins (`import { connect } from 'node:net'`) are a snapshot taken when
  // the built-in was first imported, which install.js itself did above. Without this call they would
  // still point at the unpatched originals.
  syncBuiltinESMExports();
  return guard;
}
