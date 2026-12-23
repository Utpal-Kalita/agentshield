import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const base = 'https://agentshield.roadsense-demo.workers.dev';
const target = 'https://agentshield-target.roadsense-demo.workers.dev/mcp';
mkdirSync('capture', { recursive: true });
mkdirSync('shots/submission', { recursive: true });

const browser = await chromium.launch();

async function record(name, fn) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: `capture/${name}`, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await fn(page);
  const video = page.video();
  await context.close();
  const path = await video.path();
  console.log(name, '->', path, 'errors:', errors.length);
  return path;
}

await record('beat4-scan', async (page) => {
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'shots/submission/01-landing.png', fullPage: true });
  await page.click('a[href="#scan"]');
  await page.waitForTimeout(900);
  await page.fill('#url', target);
  await page.check('#allow-write');
  await page.waitForTimeout(600);
  await page.click('#run');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'shots/submission/02-scan-running.png' });
  await page.waitForSelector('.finding', { timeout: 120000 });
  await page.waitForTimeout(1200);
  const graph = await page.$('.graph');
  if (graph) { await graph.scrollIntoViewIfNeeded(); await page.waitForTimeout(700); await page.screenshot({ path: 'shots/submission/03-report-graph.png' }); }
  const finding = await page.$('.finding');
  if (finding) { await finding.scrollIntoViewIfNeeded(); await page.waitForTimeout(700); await page.screenshot({ path: 'shots/submission/04-finding.png' }); }
  const btn = await page.$('[data-verify]');
  if (btn) {
    await btn.click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: 'shots/submission/05-chain-verified.png' });
  }
  const fix = await page.$('.fix');
  if (fix) { await fix.scrollIntoViewIfNeeded(); await page.waitForTimeout(700); await page.screenshot({ path: 'shots/submission/06-fix-policy.png' }); }
  const table = await page.$('table.tools');
  if (table) { await table.scrollIntoViewIfNeeded(); await page.waitForTimeout(700); await page.screenshot({ path: 'shots/submission/07-tool-catalog.png' }); }
});

await record('beat6-honest-zero', async (page) => {
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.click('a[href="#scan"]');
  await page.waitForTimeout(700);
  await page.fill('#url', 'https://mcp.deepwiki.com/mcp');
  await page.click('#run');
  await page.waitForSelector('.score-card', { timeout: 120000 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'shots/submission/08-honest-zero.png' });
  await page.waitForTimeout(800);
});

const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await page.goto(base, { waitUntil: 'networkidle' });
await page.click('a[href="#scan"]');
await page.fill('#url', target);
await page.check('#allow-write');
await page.click('#run');
await page.waitForSelector('.finding', { timeout: 120000 });
const score = await page.$eval('.score', (el) => el.textContent.trim());
const b = await page.$('[data-verify]');
let verified = 'no button';
if (b) { await b.click(); await page.waitForTimeout(1200); verified = (await b.textContent()).trim(); }
console.log('CLEAN RUN', JSON.stringify({ score, verified, errors: errs }));
await context.close();
await browser.close();
