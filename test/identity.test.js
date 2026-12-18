// ERC-8004 identity: the registration file, the receipt parser, and the real CLI
// (src/agent/identity.js) under the enforcing guard against an in-memory registry. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodeEventTopics, encodeAbiParameters, getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { IDENTITY_ABI, REGISTRATION_TYPE, registrationFile, toDataUri, fromDataUri, agentIdFromReceipt, validateProfile } from '../src/chain/identity.js';
import { BSC_TESTNET } from '../src/config.js';
import { readLedger, verifyLedger } from '../src/guard/ledger.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REG = BSC_TESTNET.identityRegistry.address;
const KEY = generatePrivateKey();
const ME = privateKeyToAccount(KEY).address;
const profile = validateProfile(JSON.parse(fs.readFileSync(path.join(ROOT, 'ripyu.identity.json'), 'utf8')));

test('registration file follows the spec shape and round-trips through a data: URI', () => {
  const f = registrationFile(profile, { agentId: 3318n, chainId: 97, registry: REG });
  assert.equal(f.type, REGISTRATION_TYPE);
  assert.equal(f.type, 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1');
  assert.deepEqual(f.registrations, [{ agentId: 3318, agentRegistry: `eip155:97:${REG}` }]);
  assert.equal(f.x402Support, false);
  assert.equal(f.active, true);
  assert.ok(f.image.startsWith('data:image/svg+xml;base64,'));
  const uri = toDataUri(f);
  assert.match(uri, /^data:application\/json;base64,[A-Za-z0-9+/=]+$/);
  assert.deepEqual(fromDataUri(uri), f);
  assert.equal(fromDataUri('https://example.com/a.json'), null);
});

test('profile: unknown fields, plaintext endpoints and odd images are refused', () => {
  assert.throws(() => validateProfile({ ...profile, privateKey: 'x' }), /unknown field/);
  assert.throws(() => validateProfile({ ...profile, services: [{ name: 'web', endpoint: 'http://example.com' }] }), /plaintext/);
  assert.throws(() => validateProfile({ ...profile, image: 'javascript:alert(1)' }), /image/);
  assert.throws(() => validateProfile({ ...profile, name: '' }), /name/);
});

test('agentId comes from the Registered event of this registry and this owner only', () => {
  const log = (address, agentId, owner) => ({ address, topics: encodeEventTopics({ abi: IDENTITY_ABI, eventName: 'Registered', args: { agentId, owner } }), data: encodeAbiParameters([{ type: 'string' }], ['']) });
  const other = getAddress('0x000000000000000000000000000000000000dEaD');
  assert.equal(agentIdFromReceipt({ logs: [log(REG, 7n, ME)] }, REG, ME), 7n);
  assert.equal(agentIdFromReceipt({ logs: [log(other, 7n, ME)] }, REG, ME), null, 'another contract emitting the same event');
  assert.equal(agentIdFromReceipt({ logs: [log(REG, 7n, other)] }, REG, ME), null, 'someone else registered');
  assert.equal(agentIdFromReceipt({ logs: [] }, REG, ME), null);
});

function runIdentity(cwd, extra = [], env = {}) {
  const r = spawnSync(process.execPath, [
    '--import', pathToFileURL(path.join(ROOT, 'src/guard/register.js')).href,
    '--import', pathToFileURL(path.join(ROOT, 'test/fixtures/tunnel-hook.js')).href,
    path.join(ROOT, 'src/agent/identity.js'),
    '--ripyu-guard=enforce', '--ripyu-profile=agent', `--ripyu-ledger=${path.join(cwd, 'ledger/identity.jsonl')}`,
    `--ripyu-manifest=${path.join(ROOT, 'ripyu.flows.json')}`,
    `--policy=${path.join(ROOT, 'ripyu.policy.json')}`, `--profile=${path.join(ROOT, 'ripyu.identity.json')}`,
    ...extra,
  ], { cwd, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, PRIVATE_KEY_TESTNET: KEY, ...env } });
  return { ...r, out: `${r.stdout}\n${r.stderr}` };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ripyu-identity-'));

test('dry run: verifies the registry, predicts the agentId, signs register() and sends nothing', () => {
  const cwd = tmp();
  const r = runIdentity(cwd, ['--dry-run']);
  assert.equal(r.status, 0, r.out);
  assert.ok(!r.out.includes(KEY.slice(2)), 'private key must never be printed');
  const run = JSON.parse(fs.readFileSync(path.join(cwd, 'report/identity-dry.json'), 'utf8'));
  assert.equal(run.steps.find((s) => s.name === 'registry.verify').name, 'registry.verify');
  assert.equal(run.steps.find((s) => s.name === 'identity.simulate-register').predictedAgentId, '3318');
  assert.equal(run.file.registrations[0].agentId, 3318);
  assert.deepEqual(run.txs.map((t) => [t.kind, t.status]), [['identity-register', 'dry-run']]);
  assert.ok(!fs.existsSync(path.join(cwd, 'state/journal-bsc-testnet.jsonl')), 'nothing journaled');
  assert.equal(run.decisions.DENY, 0);
});

test('register, set the on-chain registration file, read it back; a re-run sends nothing', () => {
  const cwd = tmp();
  const r = runIdentity(cwd);
  assert.equal(r.status, 0, r.out);
  const run = JSON.parse(fs.readFileSync(path.join(cwd, 'report/identity.json'), 'utf8'));
  assert.equal(run.agentId, '3318');
  assert.deepEqual(run.txs.map((t) => [t.kind, t.status]), [['identity-register', 'confirmed'], ['identity-uri', 'confirmed']]);
  assert.equal(run.onChain.tokenURIMatches, true);
  assert.equal(run.onChain.agentWallet, ME);
  assert.equal(run.file.registrations[0].agentRegistry, `eip155:97:${REG}`);
  for (const t of run.history) assert.match(t.explorerUrl, /^https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}$/);
  assert.equal(run.decisions.DENY, 0);
  const journalFile = path.join(cwd, 'state/journal-bsc-testnet.jsonl');
  assert.ok(verifyLedger(journalFile).ok);
  const j = readLedger(journalFile);
  assert.deepEqual(j.filter((e) => e.event === 'signed').map((e) => e.kind), ['identity-register', 'identity-uri']);
  assert.equal(j.filter((e) => e.journal === 'identity' && e.event === 'registered').length, 1);

  // The fake chain lives in one process, so the second run starts from a fresh registry where agent 3318
  // does not exist: the journal still says it is ours, and ownerOf must catch that.
  const again = runIdentity(cwd);
  assert.notEqual(again.status, 0, again.out);
  assert.match(again.out, /identity\.owner/);
  assert.equal(readLedger(journalFile).filter((e) => e.event === 'signed').length, 2, 'nothing new signed');
});

test('a contract that is not the registry config.js describes is refused before anything is signed', () => {
  const cwd = tmp();
  const r = runIdentity(cwd, [], { RIPYU_FAKE_SCENARIO: 'registry-impostor' });
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /\[FAIL\] registry\.verify/);
  assert.ok(!fs.existsSync(path.join(cwd, 'state/journal-bsc-testnet.jsonl')));
});

test('mainnet without --confirm-mainnet and a cap is refused', () => {
  const r = runIdentity(tmp(), ['--mainnet']);
  assert.equal(r.status, 2);
  assert.match(r.out, /mainnet needs --confirm-mainnet and --max-spend-usd/);
});
