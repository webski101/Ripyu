// Create .env with fresh keys and an IP salt. Never prints a key; never overwrites one.
//   npm run init-env                 testnet agent key, baseline key, IP salt
//   npm run init-env -- --mainnet    also: a fresh mainnet agent key and two mainnet payee keys, plus
//                                    payees.mainnet.json and ripyu.policy.mainnet.json if they do not exist
//
// The mainnet agent key is a new wallet that only ever holds the few cents a demo run needs; it is not
// your everyday wallet. The payee keys are kept (not discarded as on testnet) so the cents paid to them
// can be recovered by importing those keys into any wallet.
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const FILE = '.env';
const MAINNET = process.argv.includes('--mainnet');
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
if (MAINNET) {
  ensure('PRIVATE_KEY_MAINNET', generatePrivateKey);
  ensure('PAYEE_KEY_MAINNET_1', generatePrivateKey);
  ensure('PAYEE_KEY_MAINNET_2', generatePrivateKey);
} else if (!env.has('PRIVATE_KEY_MAINNET')) {
  env.set('PRIVATE_KEY_MAINNET', '');
}

const out = [
  '# Ripyu secrets. Gitignored. Never commit, paste or screenshot this file.',
  ...[...env].map(([k, v]) => `${k}=${v}`),
  '',
];
fs.writeFileSync(FILE, out.join('\n'), { mode: 0o600 });

const addr = (k) => privateKeyToAccount(env.get(k)).address;
console.log(created.length ? `created in .env: ${created.join(', ')}` : '.env already complete; nothing changed');
console.log(`testnet agent address:   ${addr('PRIVATE_KEY_TESTNET')}`);
console.log(`baseline (direct) address: ${addr('PRIVATE_KEY_BASELINE')}  (report only; never fund it)`);

if (!MAINNET) {
  console.log('Fund the testnet agent address with tBNB from a faucet listed at');
  console.log('https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/');
} else {
  const payee1 = addr('PAYEE_KEY_MAINNET_1');
  const payee2 = addr('PAYEE_KEY_MAINNET_2');
  const writeOnce = (file, value) => {
    if (fs.existsSync(file)) return console.log(`${file} exists; left as it is`);
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
    console.log(`wrote ${file}`);
  };
  writeOnce('payees.mainnet.json', [
    { label: 'mainnet-payee-1', address: payee1, usd: 0.1, maxUsd: 0.25 },
    { label: 'mainnet-payee-2', address: payee2, usd: 0.1, maxUsd: 0.25, token: 'WBNB' },
  ]);
  writeOnce('ripyu.policy.mainnet.json', {
    _note: 'Mainnet demo policy: two payouts of $0.10 (one BNB, one WBNB). Payee keys are PAYEE_KEY_MAINNET_1/2 in .env, so the funds can be recovered. Every run also needs --max-spend-usd.',
    network: 'bsc-mainnet',
    dailyCapUsd: 0.5,
    maxPriceAgeSec: 60,
    maxPriceMovePct: 2,
    maxConsecutiveRpcFailures: 3,
    maxGasPriceGwei: 0.5,
    allowlist: [payee1, payee2],
  });
  console.log(`MAINNET agent address:   ${addr('PRIVATE_KEY_MAINNET')}`);
  console.log(`mainnet payee addresses: ${payee1}, ${payee2}`);
  console.log('Send the MAINNET agent address a little real BNB on BNB Smart Chain (BEP20). About 0.002 BNB covers');
  console.log('both mainnet payouts ($0.20) and the ERC-8004 registration with room to spare. Do not send more.');
}
