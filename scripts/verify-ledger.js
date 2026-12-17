// Recompute every hash in one or more ledgers. Exits 1 on any break.
//   npm run verify-ledger [-- ledger/file.jsonl ...]
import fs from 'node:fs';
import path from 'node:path';
import { verifyLedger } from '../src/guard/ledger.js';

let files = process.argv.slice(2).filter((a) => !a.startsWith('--')); // --ripyu-* guard flags are not files
if (files.length === 0) {
  // Guard ledgers (ledger/) and payout journals (state/).
  files = ['ledger', 'state'].flatMap((dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f)) : []));
}
if (files.length === 0) {
  console.error('no ledgers found');
  process.exit(1);
}
let ok = true;
for (const f of files) {
  const r = verifyLedger(f);
  ok &&= r.ok;
  console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${f}: ${r.entries} entries, root ${r.rootHash}`);
  for (const e of r.errors) console.log(`     ${e}`);
}
process.exit(ok ? 0 : 1);
