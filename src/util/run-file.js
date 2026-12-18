// Write a run's report. A failed run is also kept under report/failed/ with its start time in the name,
// so the next run (which writes the same report path) can never overwrite the evidence of a failure.
import fs from 'node:fs';
import path from 'node:path';

const bigSafe = (_, v) => (typeof v === 'bigint' ? v.toString() : v);

/**
 * @param {string} out report path, e.g. report/agent-run-mainnet.json
 * @param {{ startedAt: string }} run
 * @param {boolean} failed
 * @returns {string|null} the path of the kept failure copy, if any
 */
export function writeRunFile(out, run, failed) {
  const text = `${JSON.stringify(run, bigSafe, 2)}\n`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text);
  if (!failed) return null;
  const stamp = String(run.startedAt).replace(/[:.]/g, '-');
  const kept = path.join(path.dirname(out), 'failed', `${path.basename(out, '.json')}-${stamp}.json`);
  fs.mkdirSync(path.dirname(kept), { recursive: true });
  fs.writeFileSync(kept, text);
  return kept;
}
