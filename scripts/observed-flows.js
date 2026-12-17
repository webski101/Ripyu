// Summarise a ledger into report/observed-flows.json: every distinct destination seen, which
// manifest flow it maps to, and what the guard decided. Exits 1 if anything is undeclared.
//
//   node scripts/observed-flows.js [ledger/observe.jsonl] [report/observed-flows.json]
import fs from 'node:fs';
import { readLedger, verifyLedger } from '../src/guard/ledger.js';
import { compileManifest } from '../src/guard/compile.js';

const file = process.argv[2] ?? 'ledger/observe.jsonl';
const outFile = process.argv[3] ?? 'report/observed-flows.json';
const v = verifyLedger(file);
const compiled = compileManifest(JSON.parse(fs.readFileSync('ripyu.flows.json', 'utf8')));
const entries = readLedger(file);

const groups = new Map();
for (const e of entries) {
  const key = [e.layer, e.scheme, e.host, e.port, e.flowId, e.decision, e.reason].join('|');
  const g = groups.get(key) ?? { layer: e.layer, scheme: e.scheme, host: e.host, port: e.port, flowId: e.flowId, decision: e.decision, reason: e.reason, count: 0, firstSeen: e.ts };
  g.count += 1;
  groups.set(key, g);
}
const observed = [...groups.values()].sort((a, b) => (a.flowId ?? '~').localeCompare(b.flowId ?? '~') || a.layer.localeCompare(b.layer));
const undeclared = observed.filter((g) => g.flowId === null);
const denied = observed.filter((g) => g.decision === 'DENY');
const seenIds = new Set(observed.map((g) => g.flowId).filter(Boolean));
const result = {
  ledger: file,
  ledgerVerified: v.ok,
  ledgerEntries: v.entries,
  ledgerRootHash: v.rootHash,
  manifestFlows: compiled.flows.map((f) => ({ id: f.id, route: f.route, observed: seenIds.has(f.id) })),
  observed,
  undeclaredFlows: undeclared.length,
  deniedDecisions: denied.length,
};
fs.mkdirSync('report', { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);

console.log(`ledger ${file}: ${v.entries} entries, verified=${v.ok}, root ${v.rootHash}`);
for (const g of observed) console.log(`  ${String(g.count).padStart(4)}x  ${g.decision.padEnd(18)} ${g.layer.padEnd(9)} ${`${g.scheme}://${g.host}:${g.port}`.padEnd(52)} -> ${g.flowId ?? 'UNDECLARED'}${g.decision === 'DENY' ? `  (${g.reason})` : ''}`);
for (const f of result.manifestFlows) if (!f.observed) console.log(`  manifest flow not observed: ${f.id}`);
console.log(`undeclared flows: ${undeclared.length}`);
if (!v.ok) console.log('ledger errors:', v.errors);
process.exit(undeclared.length === 0 && v.ok ? 0 : 1);
