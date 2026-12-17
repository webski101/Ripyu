// node:child_process. A child process (curl, a second node) runs outside this guard, so none
// may start. The ledger records the program name only, never its arguments.
import cp from 'node:child_process';
import path from 'node:path';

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
      if (!guard.coveredBy(['child_process'], undefined)) guard.check({ scheme: 'process', host: program(name, args[0]), port: null }, 'child_process');
      return guard.passthrough(() => orig.apply(this, args), { layer: 'child_process', host: null, port: null });
    };
  }
}
