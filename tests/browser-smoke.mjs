import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { test } from 'node:test';
import { chromium, webkit } from 'playwright';

const root = resolve('public');
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/api/')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{}');
      return;
    }
    const requested = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
    const file = resolve(root, requested);
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403).end();
      return;
    }
    const body = await readFile(file);
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' };
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
});

const address = await new Promise((resolveAddress, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolveAddress(server.address()));
});
const baseURL = `http://127.0.0.1:${address.port}`;

async function inspectViewport(browser, viewport, label, mobile = false) {
  const context = await browser.newContext({
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(baseURL, { waitUntil: 'networkidle' });
  await page.locator('#price').waitFor();
  assert.match(await page.title(), /Где прибыль МП/, `${label}: page title`);
  assert.equal(await page.locator('#profit').isVisible(), true, `${label}: calculator result is visible`);

  const initialProfit = await page.locator('#profit').innerText();
  await page.locator('#price').fill('3000');
  await page.locator('#price').dispatchEvent('input');
  await page.waitForFunction(previous => document.querySelector('#profit')?.innerText !== previous, initialProfit);
  const updatedProfit = await page.locator('#profit').innerText();
  assert.notEqual(updatedProfit, initialProfit, `${label}: changing price recalculates profit`);

  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    overflowing: [...document.querySelectorAll('body *')].map(el => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        tag: el.tagName,
        id: el.id,
        className: typeof el.className === 'string' ? el.className.slice(0, 100) : '',
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        overflowX: style.overflowX,
      };
    }).filter(el => el.right > document.documentElement.clientWidth + 1 || el.left < -1)
      .slice(0, 20),
  }));
  assert.ok(
    dimensions.document <= dimensions.viewport + 1 && dimensions.body <= dimensions.viewport + 1,
    `${label}: horizontal overflow detected: ${JSON.stringify(dimensions)}`,
  );

  await page.locator('#smsPhone').fill('+79991234567');
  await page.locator('#smsCode').fill('TestPassword123');
  assert.equal(await page.locator('#verifySmsCode').isEnabled(), true, `${label}: phone + password enable login button`);

  await page.locator('[data-pay-plan="pro"]').click();
  await page.waitForFunction(() => document.querySelector('#paymentStatus')?.textContent.includes('сначала войди в аккаунт'));
  await page.locator('[data-pay-plan="business"]').click();
  await page.waitForFunction(() => document.querySelector('#paymentStatus')?.textContent.includes('сначала войди в аккаунт'));
  assert.equal(await page.locator('#paymentStatus').isVisible(), true, `${label}: checkout feedback is visible`);
  assert.equal(await page.locator('#paymentStatus').evaluate(el => el.classList.contains('is-error')), true, `${label}: logged-out checkout shows visible error state`);
  assert.equal(await page.locator('[data-pay-plan="pro"]').isEnabled(), true, `${label}: PRO button is restored after validation`);
  assert.equal(await page.locator('[data-pay-plan="business"]').isEnabled(), true, `${label}: BUSINESS button is restored after validation`);

  assert.deepEqual(pageErrors, [], `${label}: uncaught browser errors`);
  await context.close();
}

test('responsive UI and calculator smoke checks across browser engines', async t => {
  try {
    const chrome = await chromium.launch({ headless: true });
    try {
      for (const [label, viewport, mobile] of [
        ['small phone 320px', { width: 320, height: 740 }, true],
        ['Android-sized phone 360px', { width: 360, height: 800 }, true],
        ['iPhone-sized viewport 390px', { width: 390, height: 844 }, true],
        ['tablet 768px', { width: 768, height: 1024 }, false],
        ['desktop 1366px', { width: 1366, height: 768 }, false],
        ['wide desktop 1920px', { width: 1920, height: 1080 }, false],
      ]) {
        await t.test(`Chromium: ${label}`, () => inspectViewport(chrome, viewport, label, mobile));
      }
    } finally {
      await chrome.close();
    }

    const safariEngine = await webkit.launch({ headless: true });
    try {
      await t.test('WebKit (Safari engine): iPhone-sized viewport', () =>
        inspectViewport(safariEngine, { width: 390, height: 844 }, 'WebKit iPhone-sized viewport', true));
      await t.test('WebKit (Safari engine): compact phone viewport', () =>
        inspectViewport(safariEngine, { width: 320, height: 740 }, 'WebKit compact phone', true));
    } finally {
      await safariEngine.close();
    }
  } finally {
    await new Promise(resolveClose => server.close(resolveClose));
  }
});
