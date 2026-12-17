// Create .env with fresh testnet keys and an IP salt. Never prints a key; never overwrites one.
//   npm run init-env
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const FILE = '.env';
const lines = fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8').split(/\r?\n/) : [];
const env = new Map(lines.filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

const created = [];
const ensure = (k, make) => {
  if (env.get(k)) return;
  env.set(k, make());
  created.push(k);
};
ensure('PRIVATE_KEY_TESTNET', generatePrivateKey);
ensure('PRIVATE_KEY_BASELINE', generatePrivateKey);
ensure('RIPYU_IP_SALT', () => randomBytes(32).toString('hex'));
if (!env.has('PRIVATE_KEY_MAINNET')) env.set('PRIVATE_KEY_MAINNET', '');

const out = [
  '# Ripyu secrets. Gitignored. Never commit, paste or screenshot this file.',
  ...[...env].map(([k, v]) => `${k}=${v}`),
  '',
];
fs.writeFileSync(FILE, out.join('\n'), { mode: 0o600 });

console.log(created.length ? `created in .env: ${created.join(', ')}` : '.env already complete; nothing changed');
console.log(`testnet agent address:   ${privateKeyToAccount(env.get('PRIVATE_KEY_TESTNET')).address}`);
console.log(`baseline (direct) address: ${privateKeyToAccount(env.get('PRIVATE_KEY_BASELINE')).address}  (report only; never fund it)`);
console.log('Fund the testnet agent address with tBNB from a faucet listed at');
console.log('https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/');
