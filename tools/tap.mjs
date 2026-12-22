// How soon the photo changes after a tap on a slower phone (the processor slowed down
// six times), with all 39 frame cards open. For each tap it measures the time until the
// big preview has been drawn, and the longest stretch in which the page could not react.
// Set BEFORE_DOCS to another copy of docs/ (CI uses the version before this change) to
// measure that too. Prints the numbers; it fails only if the page does not work.
// Needs playwright and a Chromium (see smoke.mjs).
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {extname, join, normalize} from 'node:path';
import {chromium} from 'playwright';
import {docs} from './serve.mjs';

const types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg'};

function serve(root) {
  const server = createServer(async (request, response) => {
    const path = normalize(new URL(request.url, 'http://x').pathname).replace(/^(\.\.[/\\])+/, '');
    try {
      const body = await readFile(join(root, path.endsWith('/') ? path + 'index.html' : path));
      response.writeHead(200, {'content-type': types[extname(path)] || 'text/html; charset=utf-8'});
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () =>
    resolve({url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close()})));
}

const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || undefined});
const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const steps = [['转一下', '#rotate'], ['加日期 (off)', '#date-on'], ['清空祝福语', '#caption-clear']];

async function measure(url) {
  const context = await browser.newContext({viewport: {width: 390, height: 844}, deviceScaleFactor: 2, hasTouch: true, isMobile: true, serviceWorkers: 'block'});
  const page = await context.newPage();
  await page.goto(url);
  await page.locator('#preview').waitFor({state: 'visible'});
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 4000;
    canvas.height = 3000;
    const ctx = canvas.getContext('2d');
    for (let i = 0; i < 400; i++) {
      ctx.fillStyle = `hsl(${i * 47 % 360} 60% 55%)`;
      ctx.fillRect(i % 20 * 200, Math.floor(i / 20) * 150, 200, 150);
    }
    return canvas.toDataURL('image/jpeg', .9).split(',')[1];
  });
  await page.setInputFiles('#file', {name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(data, 'base64')});
  for (let i = 0; i < 100 && await page.evaluate(() => document.querySelector('#save').disabled); i++) await page.waitForTimeout(100);
  await page.locator('#more').click();
  await page.locator('#frames button[data-frame="longevity"]').evaluate(card => card.click());
  await page.waitForTimeout(800);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', {rate: 6});
  const result = {};
  for (const [name, selector] of steps) {
    const runs = [];
    for (let i = 0; i < 5; i++) {
      runs.push(await page.evaluate(selector => new Promise(resolve => {
        if (selector === '#caption-clear') {
          const field = document.querySelector('#caption-text');
          field.value = '身体健康';
          field.dispatchEvent(new Event('input'));
        }
        if (selector === '#date-on') document.querySelector(selector).checked = true;
        // Let earlier drawing finish first.
        setTimeout(() => {
          const start = performance.now();
          let last = start, blocked = 0;
          const target = document.querySelector(selector);
          if (selector === '#date-on') {
            target.checked = false;
            target.dispatchEvent(new Event('change'));
          } else target.click();
          // The page draws in a frame callback asked for by the tap; the next message
          // after that frame is when it has reached the screen.
          requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
              const shown = performance.now() - start;
              const watch = () => {
                const now = performance.now();
                blocked = Math.max(blocked, now - last);
                last = now;
                if (now - start < 700) setTimeout(watch);
                else resolve([shown, blocked]);
              };
              watch();
            };
            channel.port2.postMessage(0);
          });
        }, 500);
      }), selector));
    }
    result[name] = [0, 1].map(at => Math.round(median(runs.map(run => run[at]))));
  }
  await context.close();
  return result;
}

const sites = [['now', await serve(docs)]];
if (process.env.BEFORE_DOCS) sites.unshift(['before', await serve(process.env.BEFORE_DOCS)]);
try {
  for (const [name, site] of sites) {
    const result = await measure(site.url);
    console.log(`${name}: ${Object.entries(result).map(([step, [shown, blocked]]) => `${step}: photo drawn after ${shown} ms, longest pause ${blocked} ms`).join('; ')}`);
  }
} finally {
  await browser.close();
  for (const [, site] of sites) site.close();
}
