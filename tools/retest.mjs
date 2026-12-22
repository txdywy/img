// Checks the problems an outside retest of v19 reported, on an iPhone profile, so they
// stay fixed:
// 1. Only the moment a photo was taken counts as its date (a 1976 scan too; the day a
//    file was last changed does not). A photo without one, chosen while 加日期 is on,
//    gets no date by itself. The user can enter the date, choose today or keep it blank.
// 2. After a new photo, 改字's date box on 出游纪念 shows the new photo's date; a photo
//    without one leaves the box empty, and writing a date there puts it on.
// 3. A share that finishes late does not mark a newer, unsaved photo as saved, and an
//    iPhone download only says to tap 下载 in Safari's window, never that it saved.
// 4. A photo that fails to open: the page says, in sight, that the preview is still the last one.
// Needs playwright and a Chromium (see smoke.mjs); ENGINE=webkit runs it in the engine
// of iPhone and iPad Safari and iPhone WeChat.
import * as playwright from 'playwright';
import {serve} from './serve.mjs';

const server = await serve();
const engine = process.env.ENGINE || 'chromium';
const browser = await playwright[engine].launch(engine === 'chromium' ? {executablePath: process.env.CHROMIUM_PATH || undefined} : {});
const device = playwright.devices['iPhone 12'];
const failed = [];
const seen = [];

function exifBlock(taken, tag = 0x9003) {
  const tiff = Buffer.alloc(64);
  tiff.write('II', 0, 'latin1');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x8769, 10);
  tiff.writeUInt16LE(4, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt32LE(26, 18);
  tiff.writeUInt32LE(0, 22);
  tiff.writeUInt16LE(1, 26);
  tiff.writeUInt16LE(tag, 28);
  tiff.writeUInt16LE(2, 30);
  tiff.writeUInt32LE(20, 32);
  tiff.writeUInt32LE(44, 36);
  tiff.writeUInt32LE(0, 40);
  tiff.write(`${taken}\0`, 44, 'latin1');
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

async function photo(page, color, taken, tag, size = [1200, 900]) {
  const data = await page.evaluate(({color, size}) => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (canvas.width > 4096) {
      ctx.fillStyle = '#26bc59';
      ctx.fillRect(canvas.width * .65, 0, canvas.width * .35, canvas.height);
    }
    return canvas.toDataURL('image/jpeg', .9).split(',')[1];
  }, {color, size});
  const jpeg = Buffer.from(data, 'base64');
  const buffer = taken ? Buffer.concat([jpeg.subarray(0, 2), exifBlock(taken, tag), jpeg.subarray(2)]) : jpeg;
  return {name: 'photo.jpg', mimeType: 'image/jpeg', buffer};
}

async function waitFor(page, check, arg, tries = 80) {
  for (let i = 0; i < tries; i++) {
    if (await page.evaluate(check, arg)) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

const text = (page, selector) => page.evaluate(selector => document.querySelector(selector).textContent, selector);
const ready = page => waitFor(page, () => !document.querySelector('#bar-main').disabled
  && document.querySelector('#bar-main-text').textContent === '做好照片');

// A share sheet whose first share finishes only when the test says so.
function lateShare() {
  window.shares = 0;
  navigator.canShare = data => Boolean(data && data.files && data.files.length);
  navigator.share = () => {
    window.shares++;
    if (window.shares === 1) return new Promise(resolve => { window.finishFirstShare = resolve; });
    return Promise.resolve();
  };
}

async function newPage(init) {
  const context = await browser.newContext({...device, acceptDownloads: true});
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.on('pageerror', error => failed.push(`page error: ${error.message}`));
  await page.goto(server.url);
  await waitFor(page, () => window.frameAppReady === true);
  return {context, page};
}

async function chooseTrip(page) {
  await page.locator('#filters button[data-category="travel"]').click();
  const trip = page.locator('#frames button[data-frame="trip"]');
  await trip.scrollIntoViewIfNeeded();
  await trip.click();
  await page.waitForTimeout(300);
}

const state = page => page.evaluate(() => ({
  on: document.querySelector('#date-on').checked,
  hint: document.querySelector('#bar-hint').textContent,
  status: document.querySelector('#status').textContent,
}));
async function toggle(page, want) {
  await page.locator('#date-switch').click();
  if (want && await page.locator('#date-dialog').isVisible()) await page.locator('#date-today').click();
  if (!(await waitFor(page, want => document.getElementById('date-on').checked === want, want))) {
    failed.push(`the date switch did not turn ${want ? 'on' : 'off'}`);
  }
  await page.waitForTimeout(150);
}

// 1. Which date a photo has, and a photo without one while 加日期 is on.
{
  const {context, page} = await newPage();
  await page.setInputFiles('#file', await photo(page, '#c8784c', '2019:10:01 10:00:00'));
  await ready(page);
  await toggle(page, true);
  let now = await state(page);
  seen.push(`1 dated photo, switch on: bar says "${now.hint}"`);
  if (!now.hint.includes('2019年10月1日')) failed.push(`1: the day taken was not printed (${now.hint})`);

  await page.setInputFiles('#file', await photo(page, '#4c78c8'));
  await ready(page);
  now = await state(page);
  seen.push(`1 then a photo without a date: switch ${now.on ? 'on' : 'off'}, bar "${now.hint}", status "${now.status}"`);
  if (now.on) failed.push('1: a photo without a date shows the date switch on');
  if (!now.hint.includes('没有拍照日期')) failed.push(`1: the bar does not say the photo has no date (${now.hint})`);
  await toggle(page, true);
  now = await state(page);
  if (!now.hint.includes('今天')) failed.push(`1: turning it on for a photo without a date does not say today is used (${now.hint})`);

  // Still wanted: the next photo with a date gets it at once.
  await page.setInputFiles('#file', await photo(page, '#4cc878', '1976:05:20 09:00:00'));
  await ready(page);
  now = await state(page);
  if (!now.on) failed.push('1: a photo taken in 1976 shows the switch off');
  await toggle(page, false);
  await toggle(page, true);
  now = await state(page);
  seen.push(`1 photo taken 1976: bar "${now.hint}"`);
  if (!now.hint.includes('1976年5月20日')) failed.push(`1: the 1976 date was not read (${now.hint})`);

  // Only "last changed" (0x0132): not the day it was taken.
  await page.setInputFiles('#file', await photo(page, '#c84c78', '2025:11:20 10:00:00', 0x0132));
  await ready(page);
  now = await state(page);
  seen.push(`1 photo with only a last-changed date: switch ${now.on ? 'on' : 'off'}, bar "${now.hint}"`);
  if (now.on || !now.hint.includes('没有拍照日期')) failed.push('1: the day a file was last changed is taken as the day the photo was taken');
  await context.close();
}

// 2. 出游纪念: 2008.8.8 written, then a photo taken 2019.10.1, then one without a date.
{
  const {context, page} = await newPage();
  await page.setInputFiles('#file', await photo(page, '#c8784c'));
  await ready(page);
  await chooseTrip(page);
  if ((await state(page)).on) failed.push('2: 出游纪念 shows a date for a photo without one');
  await page.locator('#words summary').click();
  const row = await page.locator('#caption-date').isVisible();
  if (!row) failed.push('2: 出游纪念 offers no date box for a photo without a date');
  else {
    await page.locator('#caption-date').fill('2008.8.8');
    if (!(await state(page)).on) failed.push('2: writing a date on 出游纪念 does not turn the date on');
    await page.locator('#caption-on').uncheck();
    if (!(await page.locator('#caption-date').isVisible())) failed.push('2: turning off the place hides the date field');
    await page.locator('#caption-date').fill('');
    if ((await state(page)).on) failed.push('2: clearing the date leaves the switch on');
  }
  await page.locator('#words [data-close-sheet]').click();
  await page.setInputFiles('#file', await photo(page, '#4c78c8', '2019:10:01 10:00:00'));
  await ready(page);
  await page.locator('#words summary').click();
  const box = await page.locator('#caption-date').inputValue();
  seen.push(`2 wrote 2008.8.8, new photo taken 2019.10.1: 改字 date box shows "${box}"`);
  if (!(await state(page)).on) failed.push('2: 出游纪念 does not show the day a photo was taken by default');
  if (box !== '2019.10.1') failed.push(`2: 改字 shows ${box} after a photo taken 2019.10.1`);
  await page.locator('#words [data-close-sheet]').click();
  await page.setInputFiles('#file', await photo(page, '#4cc878'));
  await ready(page);
  await page.locator('#words summary').click();
  const empty = await page.locator('#caption-date').inputValue();
  if (empty !== '') failed.push(`2: 改字 shows ${empty} for a photo without a date`);
  await context.close();
}

// If the page stays open past midnight, "today" means the day of the tap.
{
  const {context, page} = await newPage();
  const now = new Date(2026, 10, 30, 23, 59);
  await page.clock.setFixedTime(now);
  await page.setInputFiles('#file', await photo(page, '#4c78c8'));
  await ready(page);
  await chooseTrip(page);
  await page.clock.setFixedTime(new Date(2026, 11, 1, 0, 5));
  await toggle(page, true);
  await page.locator('#words summary').click();
  if (await page.locator('#caption-date').inputValue() !== '2026.12.1') {
    failed.push('2: a page left open past midnight adds the previous date when choosing today');
  }
  await context.close();
}

// 3. First photo shared, the share answers only after a second photo is made.
{
  const {context, page} = await newPage(lateShare);
  await page.setInputFiles('#file', await photo(page, '#c8784c'));
  await ready(page);
  await page.locator('#bar-main').click();
  await page.locator('#result-dialog').waitFor({state: 'visible'});
  await page.locator('#share').click();
  await page.waitForTimeout(200);
  await page.locator('#result-close').click();
  await page.setInputFiles('#file', await photo(page, '#4c78c8'));
  await ready(page);
  await page.locator('#bar-main').click();
  await page.locator('#result-dialog').waitFor({state: 'visible'});
  const fresh = await text(page, '#result-title');
  await page.evaluate(() => window.finishFirstShare());
  await page.waitForTimeout(300);
  const late = await text(page, '#result-title');
  seen.push(`3 second photo made, unsaved: "${fresh}"; after the first share answers late: "${late}"`);
  if (/已保存|好了/.test(late)) failed.push('3: a late share answer marks the second, unsaved photo as saved');
  await context.close();
}

// A share receipt does not mean the photo has been saved by the receiving app.
{
  const {context, page} = await newPage(() => {
    navigator.canShare = () => true;
    navigator.share = () => Promise.resolve();
  });
  await page.setInputFiles('#file', await photo(page, '#c8784c'));
  await ready(page);
  await page.locator('#bar-main').click();
  await page.locator('#share').click();
  const guarded = () => page.evaluate(() => {
    const exit = new Event('beforeunload', {cancelable: true});
    window.dispatchEvent(exit);
    return exit.defaultPrevented;
  });
  await waitFor(page, () => document.querySelector('#result-title').textContent === '已交给系统');
  if (!(await guarded())) failed.push('3: handing a photo to the system disabled unsaved protection');
  await page.locator('#result-confirm').click();
  if (await guarded()) failed.push('3: explicit save confirmation did not clear unsaved protection');
  if (!(await text(page, '#result-title')).includes('照片已保存')) failed.push('3: missing explicit saved confirmation');
  await context.close();
}

// An oversized photo is refused before creating a URL or invoking native decode.
{
  const {context, page} = await newPage(() => {
    window.createdPhotoURLs = 0;
    const makeURL = URL.createObjectURL;
    URL.createObjectURL = function (file) {
      window.createdPhotoURLs++;
      return makeURL.call(URL, file);
    };
  });
  const chunk = Buffer.from('89504e470d0a1a0a0000000d4948445200002328000023280802000000000000000000000049454e4400000000', 'hex');
  await page.setInputFiles('#file', {name: 'header-only.png', mimeType: 'image/png', buffer: chunk});
  const refused = await waitFor(page, () => document.querySelector('#status').textContent.includes('太大'));
  if (!refused || await page.evaluate(() => window.createdPhotoURLs !== 0)) {
    failed.push('4: oversized PNG header reached native image decoding');
  }
  await context.close();
}

// A 50 MP Android photo (8192×6144, 50.3 million pixels) is not refused as too big on a phone.
{
  const {context, page} = await newPage();
  // Header only: the size check passes, then decoding fails, so the page says it could not open it.
  const chunk = Buffer.from('89504e470d0a1a0a0000000d4948445200002000000018000802000000000000000000000049454e4400000000', 'hex');
  await page.setInputFiles('#file', {name: 'fifty-mp.png', mimeType: 'image/png', buffer: chunk});
  await waitFor(page, () => /打不开|太大/.test(document.querySelector('#status').textContent));
  if ((await text(page, '#status')).includes('太大')) failed.push('4: a 50 MP phone photo was refused as too big');
  await context.close();
}

// 3. iPhone download: Safari asks once more and never tells the page the answer.
{
  const {context, page} = await newPage();
  await page.setInputFiles('#file', await photo(page, '#c8784c'));
  await ready(page);
  await page.locator('#bar-main').click();
  await page.locator('#result-dialog').waitFor({state: 'visible'});
  const download = page.waitForEvent('download', {timeout: 8000}).catch(() => null);
  await page.locator('#result-download').click();
  if (!(await download)) failed.push('3: 下载 gave no file');
  const title = await text(page, '#result-title');
  const lead = await text(page, '#result-lead');
  seen.push(`3 iPhone download: "${title}" / "${lead}"`);
  if (title.includes('已保存') || !title.includes('下载')) failed.push(`3: after tapping 下载 on iPhone the window says ${title}`);
  await page.locator('#result-close').click();
  await waitFor(page, () => !document.querySelector('#result-dialog').open);
  const hint = await text(page, '#bar-hint');
  if (hint.includes('已保存') || hint.includes('还没存好')) failed.push(`3: the bar guesses whether the download was kept (${hint})`);
  const warns = await page.evaluate(() => {
    const exit = new Event('beforeunload', {cancelable: true});
    window.dispatchEvent(exit);
    return exit.defaultPrevented;
  });
  if (!warns) failed.push('3: clicking download removes the exit guard before the browser confirms a file');
  await context.close();
}

// Changing the frame while JPEG encoding is in progress invalidates that export.
{
  const {context, page} = await newPage(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      return toBlob.call(this, blob => { window.finishExport = () => callback(blob); }, ...args);
    };
  });
  await page.setInputFiles('#file', await photo(page, '#c8784c'));
  await ready(page);
  await page.locator('#bar-main').click();
  if (!(await waitFor(page, () => typeof window.finishExport === 'function'))) {
    throw new Error('3: timed out waiting for the JPEG encoder');
  }
  await page.locator('#frames button').nth(1).click();
  await page.evaluate(() => window.finishExport());
  await ready(page);
  if (await page.locator('#result-dialog').isVisible()) failed.push('3: a frame changed mid-export, but the old file is offered');
  await context.close();
}

// iOS versions before native dialog support can still use the app.
{
  const {context, page} = await newPage(() => {
    Element.prototype.replaceChildren = undefined;
    Element.prototype.scrollTo = undefined;
    HTMLDialogElement.prototype.showModal = undefined;
    HTMLDialogElement.prototype.close = undefined;
  });
  await page.locator('#help-open').click();
  await page.locator('#help-dialog form button').click();
  await page.setInputFiles('#file', await photo(page, '#4c78c8'));
  await ready(page);
  await page.locator('#dock-view').click();
  await page.locator('#frame-dialog').waitFor({state: 'visible'});
  await page.keyboard.press('Escape');
  await page.locator('#frame-dialog').waitFor({state: 'hidden'});
  await context.close();
}

// 4. A photo opens, then a file that is not a picture.
{
  const {context, page} = await newPage();
  await page.setInputFiles('#file', await photo(page, '#c8784c'));
  await ready(page);
  await page.setInputFiles('#file', {name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture at all')});
  await waitFor(page, () => !document.querySelector('#bar-main').disabled);
  await page.waitForTimeout(300);
  const main = await text(page, '#bar-main-text');
  const hint = await text(page, '#bar-hint');
  seen.push(`4 broken second photo: bar button "${main}", bar says "${hint}"`);
  if (!hint.includes('上一张')) failed.push(`4: the bar does not say the preview is still the last photo (${hint})`);
  await context.close();
}

// A small photo must fill the available space in the enlarged preview.
{
  const {context, page} = await newPage();
  await page.setInputFiles('#file', await photo(page, '#4c78c8', null, null, [160, 120]));
  await ready(page);
  const preview = await page.locator('#preview').boundingBox();
  await page.locator('#dock-view').click();
  const big = await page.locator('#frame-preview').boundingBox();
  if (big.width < preview.width || big.height < preview.height) failed.push('Small photo: 看大图 shrank the preview');
  await page.locator('#frame-dialog form button').click();
  await context.close();
}

// A rotated panorama still uses the quality and placement available in the source.
{
  const {context, page} = await newPage();
  await page.setInputFiles('#file', await photo(page, '#b34b56', null, null, [6400, 1600]));
  await ready(page);
  await page.locator('#adjust summary').click();
  await page.locator('#ratio-choices [data-ratio="1"]').click();
  await page.locator('#fit-choices [data-fit="cover"]').click();
  await page.locator('#rotate').click();
  for (let n = 0; n < 5; n++) await page.locator('#position-y [data-step="10"]').click();
  await page.locator('#adjust [data-close-sheet]').click();
  await page.locator('#bar-main').click();
  await page.locator('#result-dialog').waitFor({state: 'visible'});
  const {width, height, green} = await page.locator('#result-image').evaluate(async image => {
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, image.naturalWidth / 2, image.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
    const [r, g] = ctx.getImageData(0, 0, 1, 1).data;
    return {width: image.naturalWidth, height: image.naturalHeight, green: g > r + 70};
  });
  if (width !== height || width < 1950 || !green) {
    failed.push(`Rotated panorama: expected a sharp square with the right-hand end in view (${width} × ${height}, green=${green})`);
  }
  await context.close();
}

// 调整 on a phone: the photo can be dragged in the preview above the sheet, as the sheet
// says; with nothing cut off, a tap on the preview closes the sheet like any tap outside.
{
  const {context, page} = await newPage();
  await page.setInputFiles('#file', await photo(page, '#4c78c8', null, null, [2400, 1200]));
  await ready(page);
  await page.locator('#adjust summary').click();
  await page.locator('#dock-tools[aria-modal="true"]').waitFor({state: 'attached'});
  await page.locator('#ratio-choices [data-ratio="1"]').click();
  await page.locator('#fit-choices [data-fit="cover"]').click();
  await page.waitForTimeout(200);
  const at = await page.evaluate(() => {
    const photo = document.querySelector('#preview').getBoundingClientRect();
    return {x: photo.left + photo.width / 2, y: photo.top + photo.height / 2};
  });
  const edges = () => page.evaluate(() => [...document.querySelectorAll('#position-x button')].map(button => button.getAttribute('aria-disabled')).join());
  const before = await edges();
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x - 100, at.y, {steps: 5});
  await page.mouse.move(at.x - 400, at.y, {steps: 5});
  await page.mouse.up();
  await page.waitForTimeout(200);
  const after = await edges();
  seen.push(`调整 open, photo dragged left: move buttons at an edge ${before} -> ${after}`);
  if (before !== 'false,false' || after !== 'true,false') failed.push(`调整: dragging the photo above the sheet does not move it (${before} -> ${after})`);
  if (!(await page.evaluate(() => document.querySelector('#adjust').open))) failed.push('调整: dragging the photo closed the sheet');
  await page.locator('#reset').click();
  await page.waitForTimeout(200);
  await page.mouse.click(at.x, at.y);
  if (!(await waitFor(page, () => !document.querySelector('#adjust').open))) failed.push('调整: a tap on the preview does not close the sheet');
  await context.close();
}

// Every card follows a change, also those drawn a little later.
{
  const {context, page} = await newPage();
  await page.setInputFiles('#file', await photo(page, '#4c78c8', null, null, [1600, 800]));
  await ready(page);
  await page.locator('#more').click();
  const drawn = wide => waitFor(page, wide => {
    const cards = [...document.querySelectorAll('#frames canvas')];
    return cards.length === 39 && cards.every(canvas => (canvas.width > canvas.height) === wide
      && canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[2] > 150);
  }, wide);
  if (!(await drawn(true))) failed.push('cards: not all 39 frames show the photo');
  await page.locator('#adjust summary').click();
  await page.locator('#rotate').click();
  if (!(await drawn(false))) failed.push('cards: not all 39 frames follow 转一下');
  await context.close();
}

// The photo is finished while the help is open: it must not vanish without a word.
{
  const {context, page} = await newPage(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      return toBlob.call(this, blob => { window.finishExport = () => callback(blob); }, ...args);
    };
  });
  await page.setInputFiles('#file', await photo(page, '#c8784c'));
  await ready(page);
  await page.locator('#bar-main').click();
  await waitFor(page, () => typeof window.finishExport === 'function');
  await page.locator('#help-open').click();
  await page.evaluate(() => window.finishExport());
  await ready(page);
  if (await page.locator('#result-dialog').isVisible()) failed.push('3: the finished photo covers the help');
  await page.locator('#help-dialog form button').click();
  const hint = await text(page, '#bar-hint');
  if (!hint.includes('还没存好')) failed.push(`3: a photo finished behind the help is not mentioned (${hint})`);
  await page.locator('#bar-main').click();
  if (!(await waitFor(page, () => document.querySelector('#result-dialog').open))) failed.push('3: the photo finished behind the help cannot be saved');
  await context.close();
}

// WeChat on a computer: the mouse's right button saves, there is nothing to press with a finger.
if (engine === 'chromium') {
  const page = await browser.newPage({viewport: {width: 1100, height: 760}, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI MiniProgramEnv/Windows WindowsWechat/WMPF'});
  await page.goto(server.url);
  await page.setInputFiles('#file', await photo(page, '#c8784c'));
  await waitFor(page, () => !document.querySelector('#save').disabled);
  await page.locator('#save').click();
  await page.locator('#result-dialog').waitFor({state: 'visible'});
  const words = await page.locator('#result-dialog').innerText();
  if (!words.includes('右键') || words.includes('手指')) failed.push(`WeChat on a computer: the window says ${words}`);
  await page.close();
}

// A phone on its side starts with the tool: the button to choose a photo and the preview.
{
  const page = await browser.newPage({viewport: {width: 844, height: 390}, deviceScaleFactor: 2, hasTouch: true});
  await page.goto(server.url);
  await waitFor(page, () => window.frameAppReady === true);
  const top = await page.evaluate(() => ['#pick', '#stage'].map(id => Math.round(document.querySelector(id).getBoundingClientRect().top)));
  seen.push(`844x390: 从相册选照片 starts at ${top[0]}px, the preview at ${top[1]}px`);
  if (top[1] > 230) failed.push(`A phone on its side shows the heading instead of the tool (${top})`);
  await page.close();
}

await browser.close();
server.close();
console.log(`${engine}:\n${seen.join('\n')}`);
if (failed.length) {
  console.error(`Failed:\n${failed.join('\n')}`);
  process.exit(1);
}
console.log(`OK (${engine}): photo dates, save state, image preflight, full-view size and crop quality`);
