// node:child_process. A child process (curl, a shell, a second node) runs outside this guard, so
// none may start; the ledger records the program name only, never its arguments. The one exception
// (dashboard profile only) is a guarded Node child running a Ripyu script: see ../children.js.
import cp from 'node:child_process';
import path from 'node:path';
import { guardedChild } from '../children.js';

const FNS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];

const program = (name, first) => {
  const s = String(first ?? '');
  const word = name.startsWith('exec') && !name.startsWith('execFile') ? s.trim().split(/\s+/)[0] : s;
  return path.basename(word || '?');
};

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  for (const name of FNS) {
    const orig = cp[name];
    if (typeof orig !== 'function') continue;
    cp[name] = function (...args) {
      let call = args;
      if (!guard.coveredBy(['child_process'], undefined)) {
        const guarded = guardedChild(name, args, { registerUrl: guard.registerUrl, profile: guard.profile });
        if (guarded) call = guarded;
        else guard.check({ scheme: 'process', host: program(name, args[0]), port: null }, 'child_process');
      }
      return guard.passthrough(() => orig.apply(this, call), { layer: 'child_process', host: null, port: null });
    };
  }
}
