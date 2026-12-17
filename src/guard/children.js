// The one kind of child process the guard allows: Node itself running one of Ripyu's own scripts,
// with the guard preloaded and forced to enforce. Only in the "dashboard" profile, whose buttons
// start the bypass suite and the payout agent. The child decides and logs its own traffic in its
// own ledger, exactly as when run from the command line.
//
// Everything else stays denied: shells, curl, `node -e`, scripts outside the repository or in
// node_modules, extra node options, --ripyu-guard other than enforce, a different manifest.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FNS = new Set(['spawn', 'spawnSync', 'fork']);

/**
 * @param {string} name child_process function name
 * @param {unknown[]} args the call's arguments
 * @param {{ registerUrl: string, profile: string, execPath?: string, root?: string }} o
 * @returns {unknown[] | null} rewritten arguments to call with, or null when not allowed
 */
export function guardedChild(name, args, { registerUrl, profile, execPath = process.execPath, root = ROOT }) {
  if (profile !== 'dashboard' || !FNS.has(name)) return null;
  let [file, argv, options] = args;
  if (!Array.isArray(argv)) {
    options = argv;
    argv = [];
  }
  options ??= {};
  if (typeof options !== 'object' || options.shell) return null;

  let script;
  if (name === 'fork') {
    if (options.execPath && options.execPath !== execPath) return null;
    if (options.execArgv && options.execArgv.length) return null;
    script = file;
  } else {
    if (file !== execPath) return null;
    script = argv[0];
    argv = argv.slice(1);
  }
  if (typeof script !== 'string' || script.startsWith('-')) return null;
  const abs = path.resolve(options.cwd ?? process.cwd(), script);
  const inRoot = path.relative(root, abs);
  if (inRoot === '' || inRoot.startsWith('..') || path.isAbsolute(inRoot)) return null;
  if (inRoot.split(/[\\/]/)[0] === 'node_modules' || !/\.m?js$/.test(abs)) return null;
  if (!argv.every((a) => typeof a === 'string')) return null;
  for (const a of argv) if ((a.startsWith('--ripyu-guard=') && a !== '--ripyu-guard=enforce') || a.startsWith('--ripyu-manifest=')) return null;

  const env = { ...(options.env ?? process.env), RIPYU_GUARD: 'enforce' };
  for (const k of Object.keys(env)) if (/^node_options$/i.test(k) || k === 'RIPYU_MANIFEST') delete env[k];
  if (name === 'fork') return [abs, argv, { ...options, env, execArgv: ['--import', registerUrl] }];
  return [execPath, ['--import', registerUrl, abs, ...argv], { ...options, env }];
}
