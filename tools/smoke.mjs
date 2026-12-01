// Browser smoke test: serve docs/, open the page, choose a photo, pick a frame,
// make the JPG and check it, with no console errors along the way. On phone sizes
// it also checks the phone layout: the preview stays in sight while frames are
// picked, a category tap changes the frame at once, buttons are big enough to tap,
// and nothing scrolls sideways. Set SHOT_DIR to save screenshots of each size.
// Needs the playwright package and a Chromium (npx playwright install chromium);
// set CHROMIUM_PATH to use another Chromium build.
import {mkdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {docs, serve} from './serve.mjs';

const server = await serve();
const {url} = server;

const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || undefined});
const errors = [];
try {
  const shots = process.env.SHOT_DIR;
  if (shots) await mkdir(shots, {recursive: true});
  // The preview redraws on the next animation frame, so wait for it rather than read at once.
  const waitFor = async (page, check, arg, attempts = 30) => {
    for (let tries = 0; tries < attempts; tries++) {
      if (await page.evaluate(check, arg)) return true;
      await page.waitForTimeout(100);
    }
    return false;
  };
  const shoot = async (page, name) => shots && page.screenshot({path: join(shots, `${name}.png`)});
  for (const viewport of [{width: 1280, height: 900}, {width: 390, height: 844}, {width: 360, height: 780}]) {
    const phone = viewport.width < 700;
    const at = `${viewport.width}px`;
    const page = await browser.newPage({viewport, acceptDownloads: true, hasTouch: phone, isMobile: phone});
    page.on('console', message => message.type() === 'error' && errors.push(`${at} console: ${message.text()}`));
    page.on('pageerror', error => errors.push(`${at} page: ${error.message}`));
    page.on('response', response => response.status() >= 400 && errors.push(`${at} ${response.status()} ${response.url()}`));
    await page.goto(url);
    await page.locator('#preview').waitFor({state: 'visible'});
    await shoot(page, `${viewport.width}-1-start`);
    if (phone && !(await page.locator('#bar-main').isVisible())) errors.push(`${at}: the bottom bar is missing`);
    await page.setInputFiles('#file', join(docs, 'assets', 'example.webp'));
    await page.locator('#save:not([disabled])').waitFor({state: 'attached'});

    // A category tap puts that category's first frame on the photo straight away.
    await page.locator('#filters button', {hasText: '节庆'}).click();
    if (!(await waitFor(page, () => document.querySelector('#preview').getAttribute('aria-label').includes('福寿安康')))) {
      errors.push(`${at}: tapping 节庆 did not change the frame (${await page.locator('#preview').getAttribute('aria-label')})`);
    }
    await page.locator('#filters button', {hasText: '全部'}).click();

    if (phone) {
      // Pick a frame far down the list: the preview must still be on screen.
      await page.locator('#more').click();
      const far = page.locator('#frames button[data-frame]').nth(20);
      await far.scrollIntoViewIfNeeded();
      await far.click();
      const name = (await far.innerText()).trim();
      if (!(await waitFor(page, text => document.querySelector('#stage-badge').textContent.includes(text), name))) {
        const seen = await page.evaluate(() => ({
          badge: document.querySelector('#stage-badge').textContent,
          label: document.querySelector('#preview').getAttribute('aria-label'),
          chosen: document.querySelector('#frames [aria-pressed="true"]')?.textContent,
        }));
        errors.push(`${at}: the preview label did not follow the frame (tapped ${JSON.stringify(name)}, saw ${JSON.stringify(seen)})`);
      }
      const box = await page.locator('#preview').boundingBox();
      if (!box || box.y < 0 || box.y + box.height > viewport.height) errors.push(`${at}: the preview left the screen while picking a frame`);
      await shoot(page, `${viewport.width}-2-picking`);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (wide > 0) errors.push(`${at}: the page scrolls sideways by ${wide}px`);
      const small = await page.evaluate(() => [...document.querySelectorAll('button, summary, select, a.button')]
        .filter(el => el.offsetParent && !el.closest('dialog, .skip, details:not([open]) > :not(summary)'))
        .filter(el => { const r = el.getBoundingClientRect(); return r.height < 44 || r.width < 44; })
        .map(el => el.textContent.trim() || el.id));
      if (small.length) errors.push(`${at}: tap targets under 44px: ${small.join(', ')}`);
      await page.locator('#adjust summary').click();
      await shoot(page, `${viewport.width}-3-adjust`);
      const done = page.locator('#adjust [data-close-sheet]');
      if (!(await done.isVisible())) errors.push(`${at}: the adjust sheet did not open`);
      await done.click();
      await page.locator('#bar-main').click();
    } else {
      await page.locator('#frames button[data-frame]').nth(2).click();
      await page.locator('#save').click();
    }
    await page.locator('#result-dialog').waitFor({state: 'visible'});
    await shoot(page, `${viewport.width}-4-result`);
    const download = page.waitForEvent('download');
    await page.locator('#result-download').click();
    const file = await (await download).path();
    const bytes = await readFile(file);
    if (bytes.length < 10_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      errors.push(`${at}: download is not a JPG (${bytes.length} bytes)`);
    }
    await page.close();
  }

  // Use the production hostname with local files and a stub Google tag.
  {
    const context = await browser.newContext({serviceWorkers: 'block'});
    const origin = 'https://img.hackx64.eu.org';
    let tagRequests = 0;
    await context.route(`${origin}/**`, async route => {
      const {pathname, search} = new URL(route.request().url());
      await route.fulfill({response: await route.fetch({url: new URL(pathname + search, url).href})});
    });
    await context.route('https://www.googletagmanager.com/gtag/js?**', route => {
      if (++tagRequests === 1) return route.abort();
      return route.fulfill({contentType: 'text/javascript', body: 'window.testTagLoaded = true;'});
    });
    const page = await context.newPage();
    await page.goto(origin);
    const setConsent = async allowed => {
      await page.locator('#analytics-open').click();
      await page.locator('#analytics-choice').setChecked(allowed);
      await page.locator('#analytics-save').click();
    };
    if (tagRequests) errors.push('GA: Google tag loaded before consent');
    const failedRequest = page.waitForEvent('requestfailed', {predicate: request => request.url().includes('/gtag/js')});
    await setConsent(true);
    await failedRequest;
    if (!(await waitFor(page, () => !document.querySelector('script[src*="/gtag/js"]')))) {
      errors.push('GA: failed script was not removed');
    }
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    if (!(await waitFor(page, () => window.testTagLoaded))) errors.push('GA: tag did not retry when the browser came online');
    await page.locator('#frames button').nth(1).click();
    const events = () => page.evaluate(() => Array.from(window.dataLayer).filter(entry => entry[0] === 'event').map(entry => entry[1]));
    const before = await events();
    if (tagRequests !== 2 || before.join() !== 'page_view,frame_selected') errors.push(`GA: unexpected opt-in events: ${before.join()}`);
    const second = await context.newPage();
    await second.goto(origin);
    await second.evaluate(() => localStorage.clear());
    await page.locator('#frames button').nth(2).click();
    if ((await events()).length !== before.length) errors.push('GA: events continued after another tab cleared consent');
    await context.close();
  }

  // The saved copy: after one visit the page opens again even with no connection,
  // which means every file came from the phone rather than the network.
  {
    const at = 'saved copy';
    const context = await browser.newContext({viewport: {width: 390, height: 844}});
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(`${at} page: ${error.message}`));
    await page.goto(url);
    // Use page.evaluate polling so the site's CSP stays enabled on Playwright 1.49.
    if (!(await waitFor(page, () => Boolean(navigator.serviceWorker.controller), undefined, 100))) {
      throw new Error(`${at}: the service worker did not take control`);
    }
    server.goOffline();
    const returning = await context.newPage();
    returning.on('pageerror', error => errors.push(`${at} page: ${error.message}`));
    await returning.goto(url, {timeout: 10000});
    const ready = await waitFor(returning, () => window.frameAppReady && navigator.serviceWorker.controller);
    if (!ready || await returning.locator('#frames button').count() < 1) {
      errors.push(`${at}: the editor does not start on the first visit without a connection`);
    }
    await returning.setInputFiles('#file', join(docs, 'assets', 'example.webp'));
    if (!(await waitFor(returning, () => !document.querySelector('#save').disabled))) {
      errors.push(`${at}: cannot open a photo offline`);
    }
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('OK: JPG export on desktop and two phone sizes; phone layout, analytics consent and first offline return');
