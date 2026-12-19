// Renders the committed brand PNGs from the HTML/SVG sources in this folder.
// Development-only: it uses the Playwright + Chromium of the development environment and is not a project
// dependency. The site build (scripts/site-build.js) only copies the committed files.
//   node assets/brand/render.cjs
const path = require('path');
const { chromium } = require('playwright');
const DIR = __dirname;
const JOBS = [
  ['icon.html', 'favicon-32.png', 32, 32],
  ['icon.html', 'apple-touch-icon.png', 180, 180],
  ['og.html', 'og.png', 1200, 630],
  ['x-avatar.html', 'x-avatar.png', 1000, 1000],
  ['x-banner.html', 'x-banner.png', 1500, 500],
];
(async () => {
  const b = await chromium.launch();
  for (const [src, out, w, h] of JOBS) {
    const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    await p.goto('file://' + path.join(DIR, src));
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(150);
    await p.screenshot({ path: path.join(DIR, out), omitBackground: src === 'icon.html' });
    await p.close();
    console.log('wrote', out);
  }
  await b.close();
})();
