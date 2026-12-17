// node:worker_threads. Workers inherit the guard: the constructor makes sure --import of
// register.js is in the worker's execArgv, and that RIPYU_* settings reach its environment.
// Node does not run --import preloads for eval workers (`new Worker(code, { eval: true })`, checked on
// Node 22.23), so their code gets a synchronous require() of register.js put in front of it.
import wt from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

/** @param {import('../guard.js').Guard} guard */
export function install(guard) {
  const Orig = wt.Worker;
  const hasGuard = (argv) => argv.some((a, i) => (a === '--import' && String(argv[i + 1]).includes('guard/register.js')) || /^--import=.*guard\/register\.js/.test(a));
  class Worker extends Orig {
    constructor(filename, options = {}) {
      let execArgv = [...(options.execArgv ?? process.execArgv)];
      if (!hasGuard(execArgv.map((a) => a.replaceAll('\\', '/')))) execArgv = ['--import', guard.registerUrl, ...execArgv];
      let env = options.env;
      if (env && typeof env === 'object') {
        env = { ...env };
        for (const [k, v] of Object.entries(process.env)) if (k.startsWith('RIPYU_')) env[k] = v;
      }
      let target = filename;
      if (options.eval) {
        const reg = JSON.stringify(fileURLToPath(guard.registerUrl));
        target = `process.getBuiltinModule('node:module').createRequire(${reg})(${reg});\n${filename}`;
      }
      super(target, { ...options, execArgv, ...(env ? { env } : {}) });
    }
  }
  wt.Worker = Worker;
}
