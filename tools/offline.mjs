// Exercise the actual static build in Chromium at both Cloudflare's root and GitHub Pages' /img/.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {extname, join, resolve, sep} from 'node:path';
import {chromium} from 'playwright';
import {docs} from './serve.mjs';
import {stamp} from './stamp-assets.mjs';

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg'
};
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://offline.test');
  const pathname = url.pathname;
  if (url.searchParams.has('stall-html')) {
    response.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'});
    response.write('<!doctype html><html><head>');
    const close = setTimeout(() => response.destroy(), 7000);
    response.once('close', () => clearTimeout(close));
    return;
  }
  const scoped = pathname.startsWith('/img/') ? pathname.slice('/img'.length) : pathname;
  if (scoped === '/' && url.searchParams.has('maintenance')) {
    response.writeHead(200, {'content-type': types['.html'], 'cache-control': 'no-store'});
    response.end('<title>Maintenance</title>');
    return;
  }
  const local = resolve(docs, '.' + scoped + (scoped.endsWith('/') ? 'index.html' : ''));
  if (!local.startsWith(docs + sep)) {
    response.writeHead(404).end();
    return;
  }
  try {
    let data = await readFile(local);
    if (scoped === '/' && url.searchParams.has('broken-release')) {
      data = data.toString().replace(/app\.[a-f0-9]{12}\.js/, 'app.000000000000.js');
    }
    response.writeHead(200, {'content-type': types[extname(local)] || 'application/octet-stream', 'cache-control': 'no-store'});
    response.end(data);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const expected = stamp().files;
// Use individual evaluations rather than page.waitForFunction's in-page eval,
// which the site's CSP correctly blocks.
async function waitFor(page, predicate, message) {
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    if (await page.evaluate(predicate)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(message);
}
let browser;
try {
  browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || undefined});
  for (const prefix of ['/', '/img/']) {
    const context = await browser.newContext({serviceWorkers: 'allow', acceptDownloads: true});
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      await page.goto(origin + prefix);
      await waitFor(page, () => window.frameAppReady && !!navigator.serviceWorker.controller, prefix + ' worker did not activate');
      const snapshot = await page.evaluate(async prefix => {
        const cache = await caches.open('shiguang-shell-v6:' + prefix);
        return (await cache.keys()).map(request => new URL(request.url).pathname).sort();
      }, prefix);
      assert.ok(snapshot.includes(prefix), prefix + ' missing the cached HTML');
      assert.ok(snapshot.includes(prefix + 'assets/example.webp'), prefix + ' missing the cached sample');
      assert.ok(snapshot.every(value => value.startsWith(prefix)), prefix + ' cached outside scope');
      assert.deepEqual(snapshot.filter(value => /\.[a-f0-9]{12}\.(?:js|css)$/.test(value)),
        expected.map(file => prefix + 'assets/' + file).sort(), 'incomplete module closure');

      const start = performance.now();
      const slow = await page.goto(origin + prefix + '?stall-html', {waitUntil: 'domcontentloaded', timeout: 5500});
      assert.ok(slow && slow.ok() && slow.fromServiceWorker(), prefix + ' did not fall back for stalled HTML body');
      await waitFor(page, () => window.frameAppReady === true, prefix + ' cached app did not start after partial response');
      console.log(`OK: ${prefix} warm navigation with stalled HTML body opened in ${Math.round(performance.now() - start)} ms`);

      for (const failure of ['broken-release', 'maintenance']) {
        await page.goto(origin + prefix + '?' + failure, {waitUntil: 'domcontentloaded', timeout: 5500});
        assert.equal(await page.evaluate(() => window.frameAppReady), true, prefix + ' lost the editor during ' + failure);
      }
      await context.setOffline(true);
      const response = await page.reload({waitUntil: 'domcontentloaded'});
      assert.ok(response && response.ok() && response.fromServiceWorker(), prefix + ' offline navigation missed the worker');
      await waitFor(page, () => window.frameAppReady === true, prefix + ' app did not start offline');
      await page.locator('#preview').waitFor({state: 'visible'});
      await page.setInputFiles('#file', join(docs, 'assets', 'example.webp'));
      await page.locator('#save:not([disabled])').click();
      await page.locator('#result-dialog').waitFor({state: 'visible'});
      const download = page.waitForEvent('download');
      await page.locator('#result-download').click();
      const jpg = await readFile(await (await download).path());
      assert.ok(jpg.length > 10_000 && jpg[0] === 0xff && jpg[1] === 0xd8, prefix + ' offline export did not produce JPEG');
      assert.deepEqual(errors, [], prefix + ' raised an app error');
      console.log(`OK: ${prefix} Service Worker cache, offline startup and offline JPEG export`);
    } finally {
      await context.close();
    }
  }
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
