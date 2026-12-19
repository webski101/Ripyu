// The public site (site/) is static and says only what the evidence says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSite, writeSite, REPO, SITE_URL, BRAND_FILES } from '../scripts/site-build.js';

const html = buildSite();
const report = JSON.parse(fs.readFileSync(new URL('../report/report.json', import.meta.url), 'utf8'));

test('site: no scripts, a strict CSP, and nothing loaded from another origin', () => {
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no inline event handlers');
  assert.match(html, /http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:;/);
  // Everything the page loads (stylesheets, fonts, images) is relative.
  for (const [, url] of html.matchAll(/<(?:link|img|source|iframe)\b[^>]*\b(?:href|src)="([^"]+)"/g)) assert.ok(!/^[a-z]+:|^\/\//i.test(url), url);
});

test('site: links go only to the repository and BscScan', () => {
  const links = [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith('#'));
  assert.ok(links.length > 5);
  for (const u of links) assert.match(u, new RegExp(`^(${REPO.replace(/[.]/g, '\\.')}(/|$)|https://bscscan\\.com/tx/0x[0-9a-f]{64}$|https://testnet\\.bscscan\\.com/tx/0x[0-9a-f]{64}$)`), u);
});

test('site: figures come from the report, and the only full IPs are mixnet exits', () => {
  assert.ok(html.includes(`#${report.identities.find((i) => i.chainId === 56).agentId}`));
  for (const p of report.mainnet.payouts) assert.ok(html.includes(p.explorerUrl));
  assert.ok(html.includes(`${report.bypass.blockedAndLogged}<span class="of">/${report.bypass.required}`));
  const exits = new Set([...report.exitHistory.map((e) => e.exitIp), report.mainnet.lastRun.exitIp, ...report.echo.map((e) => e.mixnet.exitIp)]);
  const ips = [...html.matchAll(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/g)].map((m) => m[1]);
  assert.ok(ips.length > 0);
  for (const ip of ips) assert.ok(exits.has(ip) || ip === '127.0.0.1', `unexpected full IP ${ip}`); // loopback: the local dashboard
  assert.ok(html.includes(report.echo[0].direct.masked), 'the direct IP appears only masked');
});

test('site: writeSite produces the page, styles with relative font URLs, fonts and .nojekyll', () => {
  const dir = writeSite(fs.mkdtempSync(path.join(os.tmpdir(), 'ripyu-site-')));
  for (const f of ['index.html', 'base.css', 'site.css', '.nojekyll', 'fonts/inter.woff2', 'fonts/jetbrains-mono.woff2', 'fonts/Inter-OFL.txt', ...BRAND_FILES]) assert.ok(fs.existsSync(path.join(dir, f)), f);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'base.css'), 'utf8'), /url\("\//);
});

test('site: favicons are local files, and the link preview points only at the site itself', () => {
  assert.match(html, /<link rel="icon" href="favicon\.svg" type="image\/svg\+xml">/);
  assert.match(html, /<link rel="apple-touch-icon" href="apple-touch-icon\.png">/);
  assert.equal(SITE_URL, 'https://webski101.github.io/Ripyu/');
  // Crawlers need absolute URLs here; every one of them must be this site's own address.
  const absolute = [...html.matchAll(/<meta (?:property|name)="(?:og|twitter):[a-z:]+" content="(https?:[^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(absolute.sort(), [SITE_URL, `${SITE_URL}og.png`, `${SITE_URL}og.png`].sort());
  for (const f of BRAND_FILES) assert.ok(fs.existsSync(new URL(`../assets/brand/${f}`, import.meta.url)), f);
  // og.png really is the 1200x630 card the tags announce (PNG IHDR width/height).
  const png = fs.readFileSync(new URL('../assets/brand/og.png', import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
});
