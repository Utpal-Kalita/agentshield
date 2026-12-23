import { chromium } from 'playwright';
const base = process.argv[2] ?? 'http://127.0.0.1:8791';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(base, { waitUntil: 'networkidle' });
await page.screenshot({ path: 'shots/landing.png', fullPage: true });
await page.click('#example-btn');
await page.waitForSelector('.finding', { timeout: 10000 });
await page.screenshot({ path: 'shots/report-top.png' });
const trace = await page.$('.trace');
if (trace) { await trace.scrollIntoViewIfNeeded(); await page.screenshot({ path: 'shots/report-trace.png' }); }
const btn = await page.$('[data-verify]');
if (btn) {
  await btn.click();
  await page.waitForTimeout(1500);
  console.log('verify button now reads:', (await btn.textContent())?.trim());
  await page.screenshot({ path: 'shots/report-verified.png' });
}
console.log('console errors:', errors.length ? errors : 'none');
console.log('findings rendered:', await page.$$eval('.finding', (els) => els.length));
await browser.close();
